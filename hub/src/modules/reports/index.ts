// Module: reports. The Command Centre: earnings, profit, profit per hour per job, job types, makes, hours per
// person, what's happening now, and running costs. Read-only over the other modules' tables (plus the costs table).
import type { Module } from "../types";
import type { Ctx } from "../../lib/router";
import { userOf } from "../../lib/router";

import { audit } from "../../lib/audit";
import { all, first, newId, now, run } from "../../lib/db";
import { badRequest, json, notFound } from "../../lib/http";
import { bool, int, isoDate, nullable, oneOf, optional, parse, str } from "../../lib/validate";
import { isOverdue, ukToday } from "../invoices/money";

const RANGES = ["week", "month", "quarter", "year", "all"] as const;
type Range = (typeof RANGES)[number];

/** First day (YYYY-MM-DD) of the range containing today. */
export function rangeStart(range: Range, today: string): string {
  const d = new Date(`${today}T12:00:00Z`);
  if (range === "week") { const wd = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - wd); }
  else if (range === "month") d.setUTCDate(1);
  else if (range === "quarter") { d.setUTCMonth(Math.floor(d.getUTCMonth() / 3) * 3, 1); }
  else if (range === "year") d.setUTCMonth(0, 1);
  else return "2000-01-01";
  return d.toISOString().slice(0, 10);
}

const MONTHLY = { weekly: 52 / 12, monthly: 1, yearly: 1 / 12, one_off: 0 } as const;
/** Running costs over a span of days (one-off costs count when due inside it). */
export function costsOver(costs: { amount_pence: number; period: keyof typeof MONTHLY; next_due: string | null; active: number }[], from: string, to: string): number {
  const days = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1);
  return Math.round(costs.filter(c => c.active).reduce((n, c) =>
    n + (c.period === "one_off" ? (c.next_due && c.next_due >= from && c.next_due <= to ? c.amount_pence : 0) : c.amount_pence * MONTHLY[c.period] * (days / 30.44)), 0));
}

const MAKE_GROUP = (make: string | null) => {
  const m = (make || "").toLowerCase();
  if (/mercedes/.test(m)) return "Mercedes-Benz";
  if (/^(audi|volkswagen|vw|seat|skoda|cupra|porsche|bentley)/.test(m)) return "VAG";
  if (/^(bmw|mini|rolls)/.test(m)) return "BMW";
  return m ? "Other makes" : "Unknown";
};

async function command(ctx: Ctx) {
  const { env } = ctx;
  const range = (RANGES.includes(ctx.url.searchParams.get("range") as Range) ? ctx.url.searchParams.get("range") : "month") as Range;
  const today = ukToday();
  const from = rangeStart(range, today);
  const yearAgo = new Date(`${today}T12:00:00Z`); yearAgo.setUTCMonth(yearAgo.getUTCMonth() - 11, 1);
  const trendFrom = yearAgo.toISOString().slice(0, 10);

  const [docs, lines, hoursRows, running, costs, openJobs, partsWaiting, photos, sources, todayJobs, users] = await Promise.all([
    all<{ id: string; number: string; status: string; job_id: string | null; bill_name: string; vehicle_reg: string | null; issue_date: string; due_date: string | null; total_pence: number; paid_pence: number; paid_at: string | null; kind: string }>(env,
      "SELECT id, number, status, job_id, bill_name, vehicle_reg, issue_date, due_date, total_pence, paid_pence, paid_at, kind FROM documents WHERE kind = 'invoice' AND status != 'void' AND issue_date >= ?", trendFrom < from ? trendFrom : from),
    all<{ document_id: string; kind: string; qty: number; unit_pence: number; cost_pence: number | null }>(env,
      `SELECT l.document_id, l.kind, l.qty, l.unit_pence, l.cost_pence FROM document_lines l JOIN documents d ON d.id = l.document_id
        WHERE d.kind = 'invoice' AND d.status != 'void' AND d.issue_date >= ?`, trendFrom < from ? trendFrom : from),
    all<{ job_id: string; user_id: string; name: string; started_at: string; ended_at: string | null }>(env,
      "SELECT t.job_id, t.user_id, u.name, t.started_at, t.ended_at FROM time_entries t JOIN users u ON u.id = t.user_id WHERE t.started_at >= ? OR t.ended_at IS NULL", trendFrom < from ? trendFrom : from),
    all(env, `SELECT t.id, t.started_at, u.name AS user_name, j.id AS job_id, j.ref, j.title, v.reg FROM time_entries t JOIN users u ON u.id = t.user_id
               JOIN jobs j ON j.id = t.job_id LEFT JOIN vehicles v ON v.id = j.vehicle_id WHERE t.ended_at IS NULL ORDER BY t.started_at`),
    all<{ id: string; name: string; category: string; amount_pence: number; period: keyof typeof MONTHLY; next_due: string | null; active: number; notes: string | null }>(env, "SELECT * FROM costs ORDER BY active DESC, amount_pence DESC"),
    all<{ status: string; n: number }>(env, "SELECT status, COUNT(*) AS n FROM jobs WHERE status IN ('open','in_progress','waiting_parts') GROUP BY status"),
    first<{ n: number; pence: number }>(env, "SELECT COUNT(*) AS n, COALESCE(SUM(total_pence), 0) AS pence FROM supplier_invoices WHERE status IN ('pending','unmatched','failed')"),
    all<{ id: string; job_id: string; ref: string; reg: string | null; preview_key: string | null; kind: string; created_at: string }>(env,
      `SELECT f.id, f.job_id, j.ref, v.reg, f.preview_key, f.kind, f.created_at FROM job_files f JOIN jobs j ON j.id = f.job_id LEFT JOIN vehicles v ON v.id = j.vehicle_id
        WHERE f.kind = 'photo' ORDER BY f.created_at DESC LIMIT 12`),
    all<{ source: string; n: number }>(env, "SELECT c.source, COUNT(*) AS n FROM bookings b JOIN customers c ON c.id = b.customer_id WHERE b.created_at >= ? GROUP BY c.source", from),
    all(env, `SELECT j.id, j.ref, j.title, j.status, j.scheduled_time, v.reg, c.name AS customer_name FROM jobs j LEFT JOIN vehicles v ON v.id = j.vehicle_id LEFT JOIN customers c ON c.id = j.customer_id
               WHERE j.scheduled_date <= ? AND date(j.scheduled_date, '+' || (j.duration_days - 1) || ' days') >= ? AND j.status != 'cancelled' ORDER BY j.scheduled_time IS NULL, j.scheduled_time`, today, today),
    all<{ id: string; name: string }>(env, "SELECT id, name FROM users ORDER BY name"),
  ]);

  // ---- per invoice: labour, parts sales, parts cost (where we know it) ----
  const byDoc = new Map<string, { labour: number; parts: number; partsCost: number; other: number }>();
  for (const l of lines) {
    const b = byDoc.get(l.document_id) ?? { labour: 0, parts: 0, partsCost: 0, other: 0 };
    const amount = Math.round(l.qty * l.unit_pence);
    if (l.kind === "labour") b.labour += amount;
    else if (l.kind === "part") { b.parts += amount; b.partsCost += l.cost_pence != null ? Math.round(l.qty * l.cost_pence) : Math.round(amount / 1.12); }
    else b.other += amount;
    byDoc.set(l.document_id, b);
  }
  const secs = (e: { started_at: string; ended_at: string | null }) => Math.max(0, (Date.parse(e.ended_at ?? now()) - Date.parse(e.started_at)) / 1000);
  const hoursByJob = new Map<string, number>();
  for (const e of hoursRows) hoursByJob.set(e.job_id, (hoursByJob.get(e.job_id) ?? 0) + secs(e) / 3600);

  const inRange = docs.filter(d => d.issue_date >= from);
  const sum = (f: (d: typeof docs[number]) => number, list = inRange) => list.reduce((n, d) => n + f(d), 0);
  const parts = (d: typeof docs[number]) => byDoc.get(d.id) ?? { labour: 0, parts: 0, partsCost: 0, other: 0 };
  const invoiced = sum(d => d.total_pence);
  const collected = docs.filter(d => d.paid_at && d.paid_at.slice(0, 10) >= from).reduce((n, d) => n + d.paid_pence, 0)
    + sum(d => (!d.paid_at && d.paid_pence > 0 ? d.paid_pence : 0));
  const outstandingAll = await all<{ id: string; number: string; bill_name: string; vehicle_reg: string | null; issue_date: string; due_date: string | null; total_pence: number; paid_pence: number; status: string; kind: string }>(env,
    "SELECT id, number, bill_name, vehicle_reg, issue_date, due_date, total_pence, paid_pence, status, kind FROM documents WHERE kind = 'invoice' AND status = 'sent' AND paid_pence < total_pence ORDER BY issue_date");
  const outstanding = outstandingAll.reduce((n, d) => n + d.total_pence - d.paid_pence, 0);
  const overdue = outstandingAll.filter(d => isOverdue(d, today));
  const labour = sum(d => parts(d).labour), partsSales = sum(d => parts(d).parts), partsCost = sum(d => parts(d).partsCost);
  const runningCosts = costsOver(costs, from, today);
  const grossProfit = labour + (partsSales - partsCost) + sum(d => parts(d).other);
  const hoursInRange = hoursRows.filter(e => e.started_at.slice(0, 10) >= from).reduce((n, e) => n + secs(e) / 3600, 0);
  const invoicedJobHours = inRange.reduce((n, d) => n + (d.job_id ? hoursByJob.get(d.job_id) ?? 0 : 0), 0);
  const jobsDone = await first<{ n: number }>(env, "SELECT COUNT(*) AS n FROM jobs WHERE status = 'completed' AND substr(completed_at, 1, 10) >= ?", from);

  // ---- 12-month trend ----
  const months: { month: string; invoiced: number; collected: number; profit: number }[] = [];
  for (let i = 0; i < 12; i++) { const m = new Date(`${trendFrom}T12:00:00Z`); m.setUTCMonth(m.getUTCMonth() + i); months.push({ month: m.toISOString().slice(0, 7), invoiced: 0, collected: 0, profit: 0 }); }
  for (const d of docs) {
    const m = months.find(x => x.month === d.issue_date.slice(0, 7));
    if (m) { const p = parts(d); m.invoiced += d.total_pence; m.profit += p.labour + p.parts - p.partsCost + p.other; }
    const pm = months.find(x => x.month === (d.paid_at ?? "").slice(0, 7));
    if (pm) pm.collected += d.paid_pence;
  }

  // ---- by job type, by make ----
  const jobMeta = new Map((await all<{ id: string; ref: string; title: string; category: string | null; make: string | null; model: string | null; reg: string | null }>(env,
    `SELECT j.id, j.ref, j.title, j.category, v.make, v.model, v.reg FROM jobs j LEFT JOIN vehicles v ON v.id = j.vehicle_id
      WHERE j.id IN (SELECT job_id FROM documents WHERE job_id IS NOT NULL AND issue_date >= ?) OR (j.status = 'completed' AND substr(j.completed_at, 1, 10) >= ?)`, from, from)).map(j => [j.id, j]));
  const byCategory = new Map<string, { revenue: number; profit: number; hours: number; jobs: number }>();
  const byMake = new Map<string, { revenue: number; jobs: number }>();
  const jobRows = inRange.map(d => {
    const p = parts(d), j = d.job_id ? jobMeta.get(d.job_id) : undefined;
    const hours = d.job_id ? hoursByJob.get(d.job_id) ?? 0 : 0;
    const profit = p.labour + p.parts - p.partsCost + p.other;
    const cat = j?.category ?? "uncategorised";
    const c = byCategory.get(cat) ?? { revenue: 0, profit: 0, hours: 0, jobs: 0 };
    c.revenue += d.total_pence; c.profit += profit; c.hours += hours; c.jobs += 1; byCategory.set(cat, c);
    const mk = MAKE_GROUP(j?.make ?? null);
    const m = byMake.get(mk) ?? { revenue: 0, jobs: 0 }; m.revenue += d.total_pence; m.jobs += 1; byMake.set(mk, m);
    return { invoice_id: d.id, number: d.number, job_id: d.job_id, ref: j?.ref ?? null, reg: j?.reg ?? d.vehicle_reg, car: [j?.make, j?.model].filter(Boolean).join(" ") || null,
      customer: d.bill_name, category: j?.category ?? null, date: d.issue_date, total: d.total_pence, labour: p.labour, parts_margin: p.parts - p.partsCost, profit,
      hours: Math.round(hours * 10) / 10, per_hour: hours >= 0.25 ? Math.round(profit / hours) : null, paid: d.paid_pence >= d.total_pence };
  }).sort((a, b) => b.date.localeCompare(a.date));

  // ---- people: hours this range and this week ----
  const weekFrom = rangeStart("week", today);
  const people = users.map(u => {
    const mine = hoursRows.filter(e => e.user_id === u.id);
    return { id: u.id, name: u.name,
      hours_range: Math.round(mine.filter(e => e.started_at.slice(0, 10) >= from).reduce((n, e) => n + secs(e) / 3600, 0) * 10) / 10,
      hours_week: Math.round(mine.filter(e => e.started_at.slice(0, 10) >= weekFrom).reduce((n, e) => n + secs(e) / 3600, 0) * 10) / 10,
      days: [0, 1, 2, 3, 4, 5, 6].map(i => { const d = new Date(`${weekFrom}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + i); const day = d.toISOString().slice(0, 10);
        return { day, hours: Math.round(mine.filter(e => e.started_at.slice(0, 10) === day).reduce((n, e) => n + secs(e) / 3600, 0) * 10) / 10 }; }) };
  });

  return json({
    range, from, to: today,
    kpis: {
      invoiced, collected, outstanding, overdue_count: overdue.length, overdue_pence: overdue.reduce((n, d) => n + d.total_pence - d.paid_pence, 0),
      labour, parts_sales: partsSales, parts_cost: partsCost, parts_margin: partsSales - partsCost, gross_profit: grossProfit,
      running_costs: runningCosts, net_profit: grossProfit - runningCosts,
      hours: Math.round(hoursInRange * 10) / 10, per_hour: invoicedJobHours >= 0.5 ? Math.round(grossProfit / invoicedJobHours) : null,
      jobs_done: jobsDone?.n ?? 0, invoices: inRange.length, avg_invoice: inRange.length ? Math.round(invoiced / inRange.length) : 0,
    },
    trend: months,
    by_category: [...byCategory.entries()].map(([category, v]) => ({ category, ...v, hours: Math.round(v.hours * 10) / 10 })).sort((a, b) => b.revenue - a.revenue),
    by_make: [...byMake.entries()].map(([make, v]) => ({ make, ...v })).sort((a, b) => b.revenue - a.revenue),
    jobs: jobRows.slice(0, 100),
    people,
    now: { running, today: todayJobs, open_jobs: openJobs, parts_waiting: partsWaiting ?? { n: 0, pence: 0 }, unpaid: outstandingAll.slice(0, 8).map(d => ({ ...d, overdue: isOverdue(d, today) })) },
    sources,
    photos: photos.map(p => ({ ...p, url: `/api/jobs/${p.job_id}/files/${p.id}${p.preview_key ? "?v=preview" : ""}`, preview_key: undefined })),
    costs: costs.map(c => ({ ...c, monthly_pence: Math.round(c.amount_pence * MONTHLY[c.period]) })),
  });
}

// ---------- running costs ----------
const CATEGORIES = ["tools", "software", "insurance", "premises", "vehicle", "phone", "marketing", "other"] as const;
const PERIODS = ["weekly", "monthly", "yearly", "one_off"] as const;
const COST_SHAPE = { name: str({ max: 80 }), category: optional(oneOf(CATEGORIES)), amount_pence: int({ min: 0, max: 100_000_000 }), period: optional(oneOf(PERIODS)), next_due: nullable(isoDate()), notes: nullable(str({ max: 300 })), active: optional(bool()) };

async function addCost(ctx: Ctx) {
  const user = userOf(ctx);
  const c = parse(await ctx.body(), COST_SHAPE);
  const id = newId("cst"), t = now();
  await run(ctx.env, "INSERT INTO costs (id, name, category, amount_pence, period, next_due, active, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, c.name, c.category ?? "other", c.amount_pence, c.period ?? "monthly", c.next_due ?? null, c.active === false ? 0 : 1, c.notes ?? null, t, t);
  await audit(ctx.env, user.id, "cost.add", "cost", id, c);
  return json({ cost: await first(ctx.env, "SELECT * FROM costs WHERE id = ?", id) }, 201);
}

async function updateCost(ctx: Ctx) {
  const user = userOf(ctx);
  const old = await first<{ id: string }>(ctx.env, "SELECT id FROM costs WHERE id = ?", ctx.params.id);
  if (!old) throw notFound("Cost");
  const c = parse(await ctx.body(), { ...COST_SHAPE, name: optional(str({ max: 80 })), amount_pence: optional(int({ min: 0, max: 100_000_000 })) });
  const cols: Record<string, unknown> = { name: c.name, category: c.category, amount_pence: c.amount_pence, period: c.period, next_due: c.next_due, notes: c.notes, active: c.active === undefined ? undefined : c.active ? 1 : 0 };
  const keys = Object.keys(cols).filter(k => cols[k] !== undefined);
  if (!keys.length) throw badRequest("Nothing to change.");
  await run(ctx.env, `UPDATE costs SET ${keys.map(k => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`, ...keys.map(k => cols[k]), now(), old.id);
  await audit(ctx.env, user.id, "cost.update", "cost", old.id, cols);
  return json({ cost: await first(ctx.env, "SELECT * FROM costs WHERE id = ?", old.id) });
}

async function deleteCost(ctx: Ctx) {
  const old = await first<{ id: string; name: string }>(ctx.env, "SELECT id, name FROM costs WHERE id = ?", ctx.params.id);
  if (!old) throw notFound("Cost");
  await run(ctx.env, "DELETE FROM costs WHERE id = ?", old.id);
  await audit(ctx.env, userOf(ctx).id, "cost.delete", "cost", old.id, { name: old.name });
  return json({ ok: true });
}

const reports: Module = {
  name: "reports",
  register(r) {
    r.get("/api/reports/command", command);
    r.post("/api/costs", addCost);
    r.patch("/api/costs/:id", updateCost);
    r.delete("/api/costs/:id", deleteCost);
  },
};
export default reports;

