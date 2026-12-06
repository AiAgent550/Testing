// Module: parts. Supplier invoices emailed to parts@ (or uploaded) are read by AI, matched to the car's job by
// registration, and wait for approval. Approved lines become the job's parts (cost incl. VAT + markup), which the
// job's customer invoice picks up. Also parts added to a job by hand.
import type { Module } from "../types";
import type { Ctx } from "../../lib/router";
import { userOf } from "../../lib/router";
import type { Env } from "../../lib/env";
import { audit } from "../../lib/audit";
import { all, first, newId, now, run } from "../../lib/db";
import { HttpError, badRequest, conflict, json, notFound } from "../../lib/http";
import { oneOf, optional, parse, str } from "../../lib/validate";
import { toB64 } from "../../lib/crypto";
import { notify } from "../notifications";
import { costLines, extractInvoice, regCandidates, totalsAgree, unitPrice, type CostLine } from "./extract";

export const DEFAULT_MARKUP = 12;
const MAX_PDF_BYTES = 15 * 1024 * 1024;

interface SupplierInvoiceRow {
  id: string; status: string; from_email: string | null; subject: string | null; supplier: string | null; supplier_ref: string | null;
  doc_date: string | null; reg_raw: string | null; reg: string | null; vehicle_desc: string | null; job_id: string | null;
  total_pence: number | null; vat_pence: number | null; is_credit: number; lines_json: string; r2_key: string | null; filename: string | null;
  error: string | null; decided_by: string | null; decided_at: string | null; created_at: string;
}

/** Finds the car by any of the registration candidates, then its most recent job that isn't cancelled. */
async function matchJob(env: Env, regRaw: string | null): Promise<{ reg: string | null; jobId: string | null }> {
  for (const cand of regCandidates(regRaw)) {
    const v = await first<{ id: string; reg: string }>(env, "SELECT id, reg FROM vehicles WHERE reg = ?", cand);
    if (!v) continue;
    const job = await first<{ id: string }>(env,
      `SELECT id FROM jobs WHERE vehicle_id = ? AND status != 'cancelled'
        ORDER BY CASE WHEN status = 'completed' THEN 1 ELSE 0 END, updated_at DESC LIMIT 1`, v.id);
    return { reg: v.reg, jobId: job?.id ?? null };
  }
  return { reg: regCandidates(regRaw)[0] ?? null, jobId: null };
}

/**
 * Supplier invoices that arrived before their job existed (or before the job had the reg) wait as "unmatched".
 * This matches them again by reg; run when a job is created or opened and when the parts inbox is listed.
 */
export async function rematchWaiting(env: Env): Promise<number> {
  const waiting = await all<{ id: string; reg_raw: string | null; reg: string | null }>(env,
    "SELECT id, reg_raw, reg FROM supplier_invoices WHERE status = 'unmatched' AND job_id IS NULL ORDER BY created_at LIMIT 200");
  let n = 0;
  for (const w of waiting) {
    const { reg, jobId } = await matchJob(env, w.reg_raw ?? w.reg);
    if (!jobId) continue;
    await run(env, "UPDATE supplier_invoices SET job_id = ?, reg = ?, status = 'pending' WHERE id = ? AND status = 'unmatched' AND job_id IS NULL", jobId, reg, w.id);
    n++;
  }
  return n;
}

/**
 * Reads one PDF and files it. Used by the parts@ email handler and the upload button.
 * A PDF the supplier sends twice (same supplier invoice number, or same email) is only filed once.
 */
export async function ingestPdf(env: Env, pdf: Uint8Array, meta: { filename: string | null; from: string | null; subject: string | null; messageId: string | null }, exec?: ExecutionContext): Promise<{ id: string; duplicate: boolean }> {
  if (meta.messageId) {
    const seen = await first<{ id: string }>(env, "SELECT id FROM supplier_invoices WHERE message_id = ?", meta.messageId);
    if (seen) return { id: seen.id, duplicate: true };
  }
  const id = newId("sinv");
  const key = `supplier-invoices/${id}.pdf`;
  await env.FILES.put(key, pdf, { httpMetadata: { contentType: "application/pdf" } });
  const t = now();
  const x = await extractInvoice(env, toB64(pdf));

  if (!x || !x.is_invoice) {
    await run(env, `INSERT INTO supplier_invoices (id, status, from_email, subject, message_id, r2_key, filename, error, created_at)
                    VALUES (?, 'failed', ?, ?, ?, ?, ?, ?, ?)`,
      id, meta.from, meta.subject, meta.messageId, key, meta.filename, x ? "Not a parts invoice." : "The invoice couldn't be read.", t);
    await notify(env, { kind: "parts_invoice", actorId: null, link: `#/parts/${id}`, tag: `parts-${id}`, params: { reg: "?", supplier: meta.from ?? "", total: "" } }, exec);
    return { id, duplicate: false };
  }
  if (x.supplier_ref) {
    const dupe = await first<{ id: string }>(env, "SELECT id FROM supplier_invoices WHERE supplier = ? AND supplier_ref = ?", x.supplier, x.supplier_ref);
    if (dupe) { await env.FILES.delete(key); return { id: dupe.id, duplicate: true }; }
  }
  const { reg, jobId } = await matchJob(env, x.reg_raw);
  const lines = costLines(x);
  const total = x.total_amount == null ? lines.reduce((n, l) => n + l.cost_total_pence, 0) : Math.round(Math.abs(x.total_amount) * 100) * (x.is_credit ? -1 : 1);
  const warning = totalsAgree(x) ? null : "The lines don't add up to the invoice total. Check them against the PDF.";
  await run(env,
    `INSERT INTO supplier_invoices (id, status, from_email, subject, message_id, supplier, supplier_ref, doc_date, reg_raw, reg, vehicle_desc, job_id,
       total_pence, vat_pence, is_credit, lines_json, r2_key, filename, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, jobId ? "pending" : "unmatched", meta.from, meta.subject, meta.messageId, x.supplier, x.supplier_ref, x.doc_date, x.reg_raw, reg, x.vehicle_desc, jobId,
    total, x.vat_amount == null ? null : Math.round(x.vat_amount * 100), x.is_credit ? 1 : 0, JSON.stringify(lines), key, meta.filename, warning, t);
  const pounds = `£${(Math.abs(total) / 100).toFixed(2)}`;
  await notify(env, {
    kind: "parts_invoice", actorId: null, link: `#/parts/${id}`, tag: `parts-${id}`,
    params: { reg: reg ?? x.reg_raw ?? "?", supplier: x.supplier ?? "Supplier", total: x.is_credit ? `-${pounds}` : pounds },
  }, exec);
  return { id, duplicate: false };
}

// ---------- the email handler (parts@curveperformance.co.uk) ----------

/** Called by the Worker's email() entry. Keeps a copy in Gmail (unless it came from Gmail), files every PDF. */
export async function handlePartsEmail(message: ForwardableEmailMessage, env: Env, exec: ExecutionContext): Promise<void> {
  const fromGmail = !!env.STAFF_ALERT_TO && message.from.toLowerCase().includes(env.STAFF_ALERT_TO.split("@")[0].toLowerCase());
  if (!fromGmail && env.STAFF_ALERT_TO) {
    try { await message.forward(env.STAFF_ALERT_TO); } catch (err) { console.warn("parts email: forward to Gmail failed", err); }
  }
  const { default: PostalMime } = await import("postal-mime");
  const raw = await new Response(message.raw).arrayBuffer();
  const email = await PostalMime.parse(raw);
  const pdfs = (email.attachments || []).filter(a => /pdf/i.test(a.mimeType || "") || /\.pdf$/i.test(a.filename || ""));
  const from = email.from?.address ?? message.from;
  for (const [i, a] of pdfs.entries()) {
    const bytes = typeof a.content === "string" ? new TextEncoder().encode(a.content) : new Uint8Array(a.content);
    if (bytes.length > MAX_PDF_BYTES) continue;
    const messageId = email.messageId ? (pdfs.length > 1 ? `${email.messageId}#${i}` : email.messageId) : null;
    try { await ingestPdf(env, bytes, { filename: a.filename ?? null, from, subject: email.subject ?? null, messageId }, exec); }
    catch (err) { console.error("parts email: filing failed", err); }
  }
}

// ---------- the inbox ----------
const present = (r: SupplierInvoiceRow) => {
  const { lines_json, r2_key, ...rest } = r;
  return { ...rest, lines: JSON.parse(lines_json || "[]") as CostLine[], pdf_url: r2_key ? `/api/parts/${r.id}/pdf` : null };
};

async function list(ctx: Ctx) {
  await rematchWaiting(ctx.env);
  const status = ctx.url.searchParams.get("status") || "open";
  const where = status === "open" ? "s.status IN ('pending','unmatched','failed')" : status === "all" ? "1=1" : "s.status = ?";
  const rows = await all<SupplierInvoiceRow & { job_ref: string | null; job_title: string | null }>(ctx.env,
    `SELECT s.*, j.ref AS job_ref, j.title AS job_title, (SELECT e.id FROM expenses e WHERE e.supplier_invoice_id = s.id LIMIT 1) AS expense_id
      FROM supplier_invoices s LEFT JOIN jobs j ON j.id = s.job_id
      WHERE ${where} ORDER BY s.created_at DESC LIMIT 200`, ...(status === "open" || status === "all" ? [] : [status]));
  const counts = await first<{ open: number }>(ctx.env, "SELECT COUNT(*) AS open FROM supplier_invoices WHERE status IN ('pending','unmatched','failed')");
  return json({ invoices: rows.map(present), open: counts?.open ?? 0 });
}

async function mustGet(ctx: Ctx): Promise<SupplierInvoiceRow> {
  const r = await first<SupplierInvoiceRow>(ctx.env, "SELECT * FROM supplier_invoices WHERE id = ?", ctx.params.id);
  if (!r) throw notFound("Supplier invoice");
  return r;
}

async function detail(ctx: Ctx) {
  const r = await mustGet(ctx);
  const job = r.job_id ? await first(ctx.env,
    `SELECT j.id, j.ref, j.title, j.status, v.reg, v.make, v.model, c.name AS customer_name
       FROM jobs j LEFT JOIN vehicles v ON v.id = j.vehicle_id LEFT JOIN customers c ON c.id = j.customer_id WHERE j.id = ?`, r.job_id) : null;
  const expense = await first(ctx.env, "SELECT id, description, category, amount_pence, day FROM expenses WHERE supplier_invoice_id = ?", r.id);
  return json({ invoice: present(r), job, expense });
}

async function pdf(ctx: Ctx) {
  const r = await mustGet(ctx);
  if (!r.r2_key) throw notFound("PDF");
  const obj = await ctx.env.FILES.get(r.r2_key);
  if (!obj) throw notFound("PDF");
  return new Response(obj.body, { headers: { "content-type": "application/pdf", "cache-control": "private, max-age=3600", "content-disposition": `inline; filename="${(r.supplier_ref || r.id).replace(/[^\w.-]/g, "_")}.pdf"` } });
}

async function upload(ctx: Ctx) {
  const user = userOf(ctx);
  if (!(ctx.req.headers.get("content-type") || "").toLowerCase().startsWith("multipart/form-data")) throw badRequest("Send the PDF as a form upload.");
  const form = await ctx.req.formData();
  const file = form.get("file");
  if (!file || typeof file === "string") throw badRequest("Choose a PDF.", { file: "Required." });
  if (file.size > MAX_PDF_BYTES) throw new HttpError(413, "too_large", "PDFs can be up to 15 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (String.fromCharCode(...bytes.slice(0, 5)) !== "%PDF-") throw new HttpError(415, "unsupported_type", "Only PDF invoices can be read.", { file: "Not a PDF." });
  const res = await ingestPdf(ctx.env, bytes, { filename: file.name || null, from: user.name, subject: null, messageId: null }, ctx.exec);
  await audit(ctx.env, user.id, "parts.upload", "supplier_invoice", res.id, { duplicate: res.duplicate });
  const r = await first<SupplierInvoiceRow>(ctx.env, "SELECT * FROM supplier_invoices WHERE id = ?", res.id);
  return json({ invoice: r ? present(r) : null, duplicate: res.duplicate }, res.duplicate ? 200 : 201);
}

/** Approve: chosen lines become parts on the chosen job, with the markup. */
async function approve(ctx: Ctx) {
  const user = userOf(ctx);
  const r = await mustGet(ctx);
  if (r.status === "approved") throw conflict("This invoice is already approved.");
  const raw = (await ctx.body()) as Record<string, unknown>;
  const { job_id } = parse(raw, { job_id: str({ max: 64 }) });
  if (!(await first(ctx.env, "SELECT 1 AS ok FROM jobs WHERE id = ?", job_id))) throw badRequest("Some fields need fixing.", { job_id: "That job wasn't found." });
  const stored = JSON.parse(r.lines_json || "[]") as CostLine[];
  const picks: Record<string, unknown>[] = Array.isArray(raw.lines) ? (raw.lines as Record<string, unknown>[]) : stored.map(l => ({ index: l.index }));
  const t = now();
  const stmts: D1PreparedStatement[] = [];
  let added = 0;
  for (const p of picks) {
    const line = stored.find(l => l.index === Number(p.index));
    if (!line || p.include === false || line.backordered || line.cost_total_pence === 0) continue;
    const markup = typeof p.markup_pct === "number" && p.markup_pct >= 0 && p.markup_pct <= 500 ? p.markup_pct : DEFAULT_MARKUP;
    let description = (typeof p.description === "string" && p.description.trim() ? p.description.trim() : line.customer_description).slice(0, 200);
    let qty = typeof p.qty === "number" && p.qty > 0 ? p.qty : line.qty;
    // A total that doesn't split evenly per unit is kept as one line, so the money adds up exactly.
    if (line.cost_total_pence % qty !== 0) { description = qty > 1 ? `${description} (x${qty})` : description; qty = 1; }
    const unitCost = Math.round(line.cost_total_pence / qty);
    stmts.push(ctx.env.DB.prepare(
      "INSERT INTO job_parts (id, job_id, supplier_invoice_id, description, qty, cost_pence, markup_pct, price_pence, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(newId("jpt"), job_id, r.id, description, qty, unitCost, markup, unitPrice(unitCost * qty, qty, markup), user.id, t));
    added++;
  }
  stmts.push(ctx.env.DB.prepare("UPDATE supplier_invoices SET status = 'approved', job_id = ?, decided_by = ?, decided_at = ? WHERE id = ?").bind(job_id, user.id, t, r.id));
  await ctx.env.DB.batch(stmts);
  await audit(ctx.env, user.id, "parts.approve", "supplier_invoice", r.id, { job_id, lines: added });
  return json({ ok: true, added });
}

async function reject(ctx: Ctx) {
  const user = userOf(ctx);
  const r = await mustGet(ctx);
  if (r.status === "approved") throw conflict("This invoice is already approved. Remove its parts from the job instead.");
  await run(ctx.env, "UPDATE supplier_invoices SET status = 'rejected', decided_by = ?, decided_at = ? WHERE id = ?", user.id, now(), r.id);
  await audit(ctx.env, user.id, "parts.reject", "supplier_invoice", r.id, {});
  return json({ ok: true });
}

// ---------- workshop supplies: a supplier invoice that isn't for a car becomes an expense ----------
const EXPENSE_CATS = ["parts", "consumables", "tools", "fuel", "vehicle", "software", "marketing", "premises", "other"] as const;
async function toExpense(ctx: Ctx) {
  const user = userOf(ctx);
  const r = await mustGet(ctx);
  if (r.status === "approved") throw conflict("This invoice is already approved. Remove its parts from the job instead.");
  const done = await first<{ id: string }>(ctx.env, "SELECT id FROM expenses WHERE supplier_invoice_id = ?", r.id);
  if (done) throw conflict("This invoice is already in expenses.");
  const c = parse(await ctx.body(), { category: optional(oneOf(EXPENSE_CATS)), description: optional(str({ min: 1, max: 120 })) });
  const lines = JSON.parse(r.lines_json || "[]") as CostLine[];
  const what = lines.filter(l => !l.backordered && l.cost_total_pence !== 0).map(l => l.customer_description || l.description).filter(Boolean);
  const description = (c.description || what.join(", ") || `${r.supplier ?? "Supplier"} ${r.supplier_ref ?? ""}`).slice(0, 120);
  const amount = r.total_pence ?? lines.reduce((n, l) => n + l.cost_total_pence, 0);
  if (amount <= 0) throw conflict("A credit note can't be an expense.");
  const id = newId("exp"), t = now();
  await run(ctx.env, `INSERT INTO expenses (id, day, description, category, amount_pence, notes, supplier_invoice_id, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, r.doc_date ?? t.slice(0, 10), description, c.category ?? "consumables", amount,
    [r.supplier, r.supplier_ref].filter(Boolean).join(" ") || null, r.id, user.id, t, t);
  await run(ctx.env, "UPDATE supplier_invoices SET status = 'rejected', decided_by = ?, decided_at = ? WHERE id = ?", user.id, t, r.id);
  await audit(ctx.env, user.id, "parts.to_expense", "supplier_invoice", r.id, { expense_id: id, amount_pence: amount });
  return json({ expense_id: id, amount_pence: amount, description }, 201);
}

// ---------- a job's parts ----------
interface JobPartRow { id: string; job_id: string; supplier_invoice_id: string | null; description: string; qty: number; cost_pence: number; markup_pct: number; price_pence: number; created_at: string }

/** Parts on a job, for the job page and for building its customer invoice. */
export async function jobParts(env: Env, jobId: string): Promise<(JobPartRow & { supplier_ref: string | null })[]> {
  return all(env, `SELECT p.*, s.supplier_ref FROM job_parts p LEFT JOIN supplier_invoices s ON s.id = p.supplier_invoice_id
                    WHERE p.job_id = ? ORDER BY p.created_at, p.id`, jobId);
}

async function listJobParts(ctx: Ctx) {
  await rematchWaiting(ctx.env);
  const parts = await jobParts(ctx.env, ctx.params.id);
  const cost = parts.reduce((n, p) => n + p.cost_pence * p.qty, 0), price = parts.reduce((n, p) => n + Math.round(p.price_pence * p.qty), 0);
  // Supplier invoices for this job: waiting ones (to check against the PDF and add) and ones already added.
  const invoices = (await all<SupplierInvoiceRow>(ctx.env,
    "SELECT * FROM supplier_invoices WHERE job_id = ? AND status IN ('pending','unmatched','approved') ORDER BY created_at DESC", ctx.params.id)).map(present);
  return json({ parts, totals: { cost_pence: cost, price_pence: price, profit_pence: price - cost }, invoices, waiting: invoices.filter(i => i.status !== "approved") });
}

async function addJobPart(ctx: Ctx) {
  const user = userOf(ctx);
  if (!(await first(ctx.env, "SELECT 1 AS ok FROM jobs WHERE id = ?", ctx.params.id))) throw notFound("Job");
  const raw = (await ctx.body()) as Record<string, unknown>;
  const { description } = parse(raw, { description: str({ max: 200 }) });
  const n = (v: unknown, f: string, min: number, max: number) => {
    const x = typeof v === "string" ? Number(v) : v;
    if (typeof x !== "number" || !Number.isFinite(x) || x < min || x > max) throw badRequest("Some fields need fixing.", { [f]: "Check this number." });
    return x;
  };
  const qty = raw.qty === undefined ? 1 : n(raw.qty, "qty", 0.01, 1000);
  const cost = Math.round(n(raw.cost_pence, "cost_pence", 0, 10_000_000));
  const markup = raw.markup_pct === undefined ? DEFAULT_MARKUP : n(raw.markup_pct, "markup_pct", 0, 500);
  const price = raw.price_pence === undefined || raw.price_pence === null ? Math.round(cost * (1 + markup / 100)) : Math.round(n(raw.price_pence, "price_pence", 0, 10_000_000));
  const id = newId("jpt");
  await run(ctx.env, "INSERT INTO job_parts (id, job_id, description, qty, cost_pence, markup_pct, price_pence, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, ctx.params.id, description, qty, cost, markup, price, user.id, now());
  await audit(ctx.env, user.id, "parts.add", "job", ctx.params.id, { part_id: id, description, cost, price });
  return json({ part: await first(ctx.env, "SELECT * FROM job_parts WHERE id = ?", id) }, 201);
}

async function deleteJobPart(ctx: Ctx) {
  const p = await first<JobPartRow>(ctx.env, "SELECT * FROM job_parts WHERE id = ? AND job_id = ?", ctx.params.partId, ctx.params.id);
  if (!p) throw notFound("Part");
  await run(ctx.env, "DELETE FROM job_parts WHERE id = ?", p.id);
  await audit(ctx.env, userOf(ctx).id, "parts.remove", "job", p.job_id, { part_id: p.id, description: p.description });
  return json({ ok: true });
}

const parts: Module = {
  name: "parts",
  register(r) {
    r.get("/api/parts", list);
    r.post("/api/parts/upload", upload);
    r.get("/api/parts/:id", detail);
    r.get("/api/parts/:id/pdf", pdf);
    r.post("/api/parts/:id/approve", approve);
    r.post("/api/parts/:id/reject", reject);
    r.post("/api/parts/:id/expense", toExpense);
    r.get("/api/jobs/:id/parts", listJobParts);
    r.post("/api/jobs/:id/parts", addJobPart);
    r.delete("/api/jobs/:id/parts/:partId", deleteJobPart);
  },
};
export default parts;
