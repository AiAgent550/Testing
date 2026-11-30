// Module: cash. Jobs paid in cash with no invoice, invoices paid in cash, and the cash vault: what cash is in hand,
// with every movement in and out (cash jobs, cash invoice payments, cash put in, taken out, banked, expenses paid in cash).
import type { Module } from "../types";
import type { Ctx } from "../../lib/router";
import { userOf } from "../../lib/router";
import type { Env } from "../../lib/env";
import { audit } from "../../lib/audit";
import { all, first, newId, now, run } from "../../lib/db";
import { badRequest, conflict, json, notFound } from "../../lib/http";
import { int, isoDate, nullable, oneOf, optional, parse, str } from "../../lib/validate";
import { ukToday } from "../invoices/money";

const KINDS = ["job", "in", "out", "banked"] as const; // 'invoice' entries are made by "Paid in cash" on an invoice
const CATEGORIES = ["service", "mechanical", "remap", "electrical", "keys_coding", "diagnostics", "other"] as const;
export const CASH_IN = ["job", "invoice", "in"];

export type CashRow = { id: string; day: string; kind: string; amount_pence: number; description: string; category: string | null; parts_cost_pence: number;
  job_id: string | null; document_id: string | null; job_ref: string | null; job_title: string | null; job_category: string | null; reg: string | null;
  make: string | null; model: string | null; doc_number: string | null; created_at: string };
export const CASH_SELECT = `SELECT e.id, e.day, e.kind, e.amount_pence, e.description, e.category, e.parts_cost_pence, e.job_id, e.document_id, e.created_at,
    j.ref AS job_ref, j.title AS job_title, j.category AS job_category, COALESCE(v.reg, d.vehicle_reg) AS reg, v.make, v.model, d.number AS doc_number
  FROM cash_entries e LEFT JOIN jobs j ON j.id = e.job_id LEFT JOIN vehicles v ON v.id = j.vehicle_id LEFT JOIN documents d ON d.id = e.document_id`;

/** Cash in hand right now. */
export async function vaultBalance(env: Env): Promise<number> {
  const r = await first<{ inn: number; out: number; exp: number }>(env,
    `SELECT (SELECT COALESCE(SUM(amount_pence), 0) FROM cash_entries WHERE kind IN ('job','invoice','in')) AS inn,
            (SELECT COALESCE(SUM(amount_pence), 0) FROM cash_entries WHERE kind IN ('out','banked')) AS out,
            (SELECT COALESCE(SUM(amount_pence), 0) FROM expenses WHERE paid_cash = 1)
              + (SELECT COALESCE(SUM(amount_pence), 0) FROM supplier_payments WHERE method = 'cash') AS exp`);
  return (r?.inn ?? 0) - (r?.out ?? 0) - (r?.exp ?? 0);
}

async function vault(ctx: Ctx) {
  const { env } = ctx;
  const [entries, expenses, balance, supplierPaid] = await Promise.all([
    all<CashRow>(env, `${CASH_SELECT} ORDER BY e.day DESC, e.created_at DESC LIMIT 300`),
    all<{ id: string; day: string; description: string; amount_pence: number; created_at: string }>(env,
      `SELECT e.id, e.day, e.description, e.amount_pence, e.category, e.job_id, e.document_id, e.notes, e.paid_cash, e.created_at, d.number AS doc_number, d.bill_name AS doc_bill_name, d.vehicle_reg AS reg
         FROM expenses e LEFT JOIN documents d ON d.id = e.document_id WHERE e.paid_cash = 1 ORDER BY e.day DESC, e.created_at DESC LIMIT 300`),
    vaultBalance(env),
    all<{ id: string; day: string; supplier: string; amount_pence: number; notes: string | null; created_at: string }>(env,
      "SELECT id, day, supplier, amount_pence, notes, created_at FROM supplier_payments WHERE method = 'cash' ORDER BY day DESC LIMIT 300"),
  ]);
  const moves = [
    ...supplierPaid.map(p => ({ ...p, description: `${p.supplier}${p.notes ? ` · ${p.notes}` : ""}`, kind: "supplier", source: "supplier", signed: -p.amount_pence })),
    ...entries.map(e => ({ ...e, source: "cash", signed: CASH_IN.includes(e.kind) ? e.amount_pence : -e.amount_pence })),
    ...expenses.map(e => ({ ...e, kind: "expense", source: "expense", signed: -e.amount_pence })),
  ].sort((a, b) => b.day.localeCompare(a.day) || b.created_at.localeCompare(a.created_at)).slice(0, 300);
  const month = ukToday().slice(0, 7);
  const thisMonth = moves.filter(m => m.day.startsWith(month));
  return json({ balance, moves,
    month: { in: thisMonth.filter(m => m.signed > 0).reduce((n, m) => n + m.signed, 0), out: -thisMonth.filter(m => m.signed < 0).reduce((n, m) => n + m.signed, 0),
      jobs: thisMonth.filter(m => m.kind === "job").reduce((n, m) => n + m.signed, 0) } });
}

const SHAPE = { kind: oneOf(KINDS), day: isoDate(), amount_pence: int({ min: 1, max: 100_000_000 }), description: str({ min: 1, max: 160 }),
  category: nullable(oneOf(CATEGORIES)), parts_cost_pence: optional(int({ min: 0, max: 100_000_000 })), job_id: nullable(str({ max: 40 })) };

async function checkJob(ctx: Ctx, jobId: string | null | undefined) {
  if (jobId && !(await first(ctx.env, "SELECT id FROM jobs WHERE id = ?", jobId))) throw badRequest("Pick a job from the list.", { job_id: "Not found." });
}

async function addEntry(ctx: Ctx) {
  const user = userOf(ctx);
  const c = parse(await ctx.body(), SHAPE);
  await checkJob(ctx, c.job_id);
  const id = newId("csh"), t = now();
  await run(ctx.env, `INSERT INTO cash_entries (id, day, kind, amount_pence, description, category, parts_cost_pence, job_id, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, c.day, c.kind, c.amount_pence, c.description, c.kind === "job" ? c.category ?? null : null,
    c.kind === "job" ? c.parts_cost_pence ?? 0 : 0, c.job_id ?? null, user.id, t, t);
  await audit(ctx.env, user.id, "cash.add", "cash", id, c);
  return json({ entry: await first(ctx.env, `${CASH_SELECT} WHERE e.id = ?`, id), balance: await vaultBalance(ctx.env) }, 201);
}

async function updateEntry(ctx: Ctx) {
  const user = userOf(ctx);
  const old = await first<{ id: string; kind: string }>(ctx.env, "SELECT id, kind FROM cash_entries WHERE id = ?", ctx.params.id);
  if (!old) throw notFound("Cash entry");
  if (old.kind === "invoice") throw conflict("This came from an invoice paid in cash. Delete it to undo the payment.");
  const c = parse(await ctx.body(), { ...SHAPE, kind: optional(oneOf(KINDS)), day: optional(isoDate()), amount_pence: optional(int({ min: 1, max: 100_000_000 })), description: optional(str({ min: 1, max: 160 })) });
  await checkJob(ctx, c.job_id);
  const cols: Record<string, unknown> = { kind: c.kind, day: c.day, amount_pence: c.amount_pence, description: c.description, category: c.category, parts_cost_pence: c.parts_cost_pence, job_id: c.job_id };
  const keys = Object.keys(cols).filter(k => cols[k] !== undefined);
  if (!keys.length) throw badRequest("Nothing to change.");
  await run(ctx.env, `UPDATE cash_entries SET ${keys.map(k => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`, ...keys.map(k => cols[k]), now(), old.id);
  await audit(ctx.env, user.id, "cash.update", "cash", old.id, cols);
  return json({ entry: await first(ctx.env, `${CASH_SELECT} WHERE e.id = ?`, old.id), balance: await vaultBalance(ctx.env) });
}

async function deleteEntry(ctx: Ctx) {
  const user = userOf(ctx);
  const old = await first<{ id: string; kind: string; description: string; document_id: string | null; amount_pence: number }>(ctx.env,
    "SELECT id, kind, description, document_id, amount_pence FROM cash_entries WHERE id = ?", ctx.params.id);
  if (!old) throw notFound("Cash entry");
  await run(ctx.env, "DELETE FROM cash_entries WHERE id = ?", old.id);
  if (old.kind === "invoice" && old.document_id) {
    // Undo the cash payment on the invoice.
    await run(ctx.env, `UPDATE documents SET paid_pence = MAX(0, paid_pence - ?), status = CASE WHEN status = 'paid' THEN 'sent' ELSE status END,
      paid_at = NULL, paid_method = NULL, updated_at = ? WHERE id = ?`, old.amount_pence, now(), old.document_id);
  }
  await audit(ctx.env, user.id, "cash.delete", "cash", old.id, { kind: old.kind, description: old.description });
  return json({ ok: true, balance: await vaultBalance(ctx.env) });
}

/** "Paid in cash" on an invoice: marks it paid and puts what was owed into the vault. */
async function invoicePaidCash(ctx: Ctx) {
  const user = userOf(ctx);
  const doc = await first<{ id: string; number: string; kind: string; status: string; total_pence: number; paid_pence: number; bill_name: string; job_id: string | null }>(ctx.env,
    "SELECT id, number, kind, status, total_pence, paid_pence, bill_name, job_id FROM documents WHERE id = ?", ctx.params.id);
  if (!doc || doc.kind !== "invoice") throw notFound("Invoice");
  if (doc.status === "void") throw conflict("This document is void. Make a new one instead.");
  const owed = doc.total_pence - doc.paid_pence;
  if (owed <= 0) throw conflict("This invoice is already paid.");
  const t = now(), id = newId("csh");
  await run(ctx.env, "UPDATE documents SET status = 'paid', paid_pence = total_pence, paid_at = ?, paid_method = 'cash', updated_at = ? WHERE id = ?", t, t, doc.id);
  await run(ctx.env, `INSERT INTO cash_entries (id, day, kind, amount_pence, description, job_id, document_id, created_by, created_at, updated_at)
    VALUES (?, ?, 'invoice', ?, ?, ?, ?, ?, ?, ?)`, id, ukToday(), owed, `${doc.number} · ${doc.bill_name}`, doc.job_id, doc.id, user.id, t, t);
  await audit(ctx.env, user.id, "invoice.paid_cash", "document", doc.id, { amount_pence: owed });
  return json({ ok: true, amount_pence: owed, balance: await vaultBalance(ctx.env) });
}

const cash: Module = {
  name: "cash",
  register(r) {
    r.get("/api/cash", vault);
    r.post("/api/cash", addEntry);
    r.patch("/api/cash/:id", updateEntry);
    r.delete("/api/cash/:id", deleteEntry);
    r.post("/api/documents/:id/paid-cash", invoicePaidCash);
  },
};
export default cash;
