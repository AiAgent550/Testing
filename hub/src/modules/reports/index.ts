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
import { CASH_SELECT, type CashRow, vaultBalance } from "../cash";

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

type DocSums = { labour: number; parts: number; partsCost: number; other: number; expenses: number };
type ExpenseRow = { id: string; day: string; description: string; category: string; amount_pence: number; paid_cash: number; job_id: string | null; document_id: string | null; notes: string | null;
  job_ref: string | null; job_reg: string | null; doc_number: string | null; doc_bill_name: string | null };
const EXPENSE_SELECT = `SELECT e.id, e.day, e.description, e.category, e.amount_pence, e.paid_cash, e.job_id, e.document_id, e.notes, j.ref AS job_ref,
    COALESCE(v.reg, d.vehicle_reg) AS job_reg, d.number AS doc_number, d.bill_name AS doc_bill_name
  FROM expenses e LEFT JOIN jobs j ON j.id = e.job_id LEFT JOIN vehicles v ON v.id = j.vehicle_id LEFT JOIN documents d ON d.id = e.document_id`;

async function command(ctx: Ctx) {
  const { env } = ctx;
  const range = (RANGES.includes(ctx.url.searchParams.get("range") as Range) ? ctx.url.searchParams.get("range") : "month") as Range;
  const today = ukToday();
  const from = rangeStart(range, today);
  const yearAgo = new Date(`${today}T12:00:00Z`); yearAgo.setUTCMonth(yearAgo.getUTCMonth() - 11, 1);
  const trendFrom = yearAgo.toISOString().slice(0, 10);

  const since = trendFrom < from ? trendFrom : from;
  const [docs, lines, hoursRows, running, costs, openJobs, partsWaiting, photos, sources, todayJobs, users, expenseRows, recentDocs, cashJobs, vault] = await Promise.all([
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
    all<ExpenseRow>(env, `${EXPENSE_SELECT} WHERE e.day >= ? OR e.document_id IN (SELECT id FROM documents WHERE issue_date >= ?) ORDER BY e.day DESC, e.created_at DESC`, since, since),
    all<{ id: string; number: string; bill_name: string; vehicle_reg: string | null; issue_date: string; job_id: string | null }>(env,
      "SELECT id, number, bill_name, vehicle_reg, issue_date, job_id FROM documents WHERE kind = 'invoice' AND status != 'void' ORDER BY issue_date DESC, number DESC LIMIT 60"),
    all<CashRow>(env, `${CASH_SELECT} WHERE e.kind = 'job' AND e.day >= ? ORDER BY e.day DESC`, since),
    vaultBalance(env),
  ]);

  // ---- per invoice: labour, parts sales, parts cost (where we know it) ----
  const byDoc = new Map<string, DocSums>();
  for (const l of lines) {
    const b = byDoc.get(l.document_id) ?? { labour: 0, parts: 0, partsCost: 0, other: 0, expenses: 0 };
    const amount = Math.round(l.qty * l.unit_pence);
    if (l.kind === "labour") b.labour += amount;
    else if (l.kind === "part") { b.parts += amount; b.partsCost += l.cost_pence != null ? Math.round(l.qty * l.cost_pence) : Math.round(amount / 1.12); }
    else b.other += amount;
    byDoc.set(l.document_id, b);
  }
  const secs = (e: { started_at: string; ended_at: string | null }) => Math.max(0, (Date.parse(e.ended_at ?? now()) - Date.parse(e.started_at)) / 1000);
  const hoursByJob = new Map<string, number>();
  for (const e of hoursRows) hoursByJob.set(e.job_id, (hoursByJob.get(e.job_id) ?? 0) + secs(e) / 3600);

  // ---- expenses: linked to an invoice (or to a job that has one) come off that job; the rest off the period ----
  const docByJob = new Map<string, string>();
  for (const d of [...docs].sort((a, b) => a.issue_date.localeCompare(b.issue_date))) if (d.job_id) docByJob.set(d.job_id, d.id);
  const docIds = new Set(docs.map(d => d.id));
  const expByDoc = new Map<string, number>();
  const cashByJob = new Map<string, string>();
  for (const c of [...cashJobs].reverse()) if (c.job_id) cashByJob.set(c.job_id, c.id);
  const expByCash = new Map<string, number>();
  const general: ExpenseRow[] = [];
  for (const e of expenseRows) {
    const docId = e.document_id && docIds.has(e.document_id) ? e.document_id : e.job_id ? docByJob.get(e.job_id) : undefined;
    const cashId = !docId && !e.document_id && e.job_id ? cashByJob.get(e.job_id) : undefined;
    if (docId) expByDoc.set(docId, (expByDoc.get(docId) ?? 0) + e.amount_pence);
    else if (cashId) expByCash.set(cashId, (expByCash.get(cashId) ?? 0) + e.amount_pence);
    else if (!e.document_id) general.push(e);
  }
  const cashProfit = (c: CashRow) => c.amount_pence - c.parts_cost_pence - (expByCash.get(c.id) ?? 0);
  const cashInRange = cashJobs.filter(c => c.day >= from && c.day <= today);
  const cashTakings = cashInRange.reduce((n, c) => n + c.amount_pence, 0);
  for (const [id, b] of byDoc) b.expenses = expByDoc.get(id) ?? 0;
  for (const id of expByDoc.keys()) if (!byDoc.has(id)) byDoc.set(id, { labour: 0, parts: 0, partsCost: 0, other: 0, expenses: expByDoc.get(id) ?? 0 });
  const jobProfit = (p: DocSums) => p.labour + p.parts - p.partsCost + p.other - p.expenses;

  const inRange = docs.filter(d => d.issue_date >= from);
  const sum = (f: (d: typeof docs[number]) => number, list = inRange) => list.reduce((n, d) => n + f(d), 0);
  const parts = (d: typeof docs[number]): DocSums => byDoc.get(d.id) ?? { labour: 0, parts: 0, partsCost: 0, other: 0, expenses: 0 };
  const invoiced = sum(d => d.total_pence) + cashTakings;
  const collected = cashTakings + docs.filter(d => d.paid_at && d.paid_at.slice(0, 10) >= from).reduce((n, d) => n + d.paid_pence, 0)
    + sum(d => (!d.paid_at && d.paid_pence > 0 ? d.paid_pence : 0));
  const outstandingAll = await all<{ id: string; number: string; bill_name: string; vehicle_reg: string | null; issue_date: string; due_date: string | null; total_pence: number; paid_pence: number; status: string; kind: string }>(env,
    "SELECT id, number, bill_name, vehicle_reg, issue_date, due_date, total_pence, paid_pence, status, kind FROM documents WHERE kind = 'invoice' AND status = 'sent' AND paid_pence < total_pence ORDER BY issue_date");
  const outstanding = outstandingAll.reduce((n, d) => n + d.total_pence - d.paid_pence, 0);
  const overdue = outstandingAll.filter(d => isOverdue(d, today));
  const labour = sum(d => parts(d).labour), partsSales = sum(d => parts(d).parts), partsCost = sum(d => parts(d).partsCost);
  const runningCosts = costsOver(costs, from, today);
  const jobExpenses = sum(d => parts(d).expenses);
  const grossProfit = labour + (partsSales - partsCost) + sum(d => parts(d).other) - jobExpenses + cashInRange.reduce((n, c) => n + cashProfit(c), 0);
  const generalInRange = general.filter(e => e.day >= from && e.day <= today);
  const otherExpenses = generalInRange.reduce((n, e) => n + e.amount_pence, 0);
  const hoursInRange = hoursRows.filter(e => e.started_at.slice(0, 10) >= from).reduce((n, e) => n + secs(e) / 3600, 0);
  const invoicedJobHours = inRange.reduce((n, d) => n + (d.job_id ? hoursByJob.get(d.job_id) ?? 0 : 0), 0)
    + cashInRange.reduce((n, c) => n + (c.job_id && !docByJob.has(c.job_id) ? hoursByJob.get(c.job_id) ?? 0 : 0), 0);
  const jobsDone = await first<{ n: number }>(env, "SELECT COUNT(*) AS n FROM jobs WHERE status = 'completed' AND substr(completed_at, 1, 10) >= ?", from);

  // ---- 12-month trend ----
  const months: { month: string; invoiced: number; collected: number; profit: number }[] = [];
  for (let i = 0; i < 12; i++) { const m = new Date(`${trendFrom}T12:00:00Z`); m.setUTCMonth(m.getUTCMonth() + i); months.push({ month: m.toISOString().slice(0, 7), invoiced: 0, collected: 0, profit: 0 }); }
  for (const d of docs) {
    const m = months.find(x => x.month === d.issue_date.slice(0, 7));
    if (m) { m.invoiced += d.total_pence; m.profit += jobProfit(parts(d)); }
    const pm = months.find(x => x.month === (d.paid_at ?? "").slice(0, 7));
    if (pm) pm.collected += d.paid_pence;
  }
  for (const e of general) { const m = months.find(x => x.month === e.day.slice(0, 7)); if (m) m.profit -= e.amount_pence; }
  for (const c of cashJobs) { const m = months.find(x => x.month === c.day.slice(0, 7)); if (m) { m.invoiced += c.amount_pence; m.collected += c.amount_pence; m.profit += cashProfit(c); } }

  // ---- by job type, by make ----
  const jobMeta = new Map((await all<{ id: string; ref: string; title: string; category: string | null; make: string | null; model: string | null; reg: string | null }>(env,
    `SELECT j.id, j.ref, j.title, j.category, v.make, v.model, v.reg FROM jobs j LEFT JOIN vehicles v ON v.id = j.vehicle_id
      WHERE j.id IN (SELECT job_id FROM documents WHERE job_id IS NOT NULL AND issue_date >= ?) OR (j.status = 'completed' AND substr(j.completed_at, 1, 10) >= ?)`, from, from)).map(j => [j.id, j]));
  const byCategory = new Map<string, { revenue: number; profit: number; hours: number; jobs: number }>();
  const byMake = new Map<string, { revenue: number; jobs: number }>();
  const jobRows = inRange.map(d => {
    const p = parts(d), j = d.job_id ? jobMeta.get(d.job_id) : undefined;
    const hours = d.job_id ? hoursByJob.get(d.job_id) ?? 0 : 0;
    const profit = jobProfit(p);
    const cat = j?.category ?? "uncategorised";
    const c = byCategory.get(cat) ?? { revenue: 0, profit: 0, hours: 0, jobs: 0 };
    c.revenue += d.total_pence; c.profit += profit; c.hours += hours; c.jobs += 1; byCategory.set(cat, c);
    const mk = MAKE_GROUP(j?.make ?? null);
    const m = byMake.get(mk) ?? { revenue: 0, jobs: 0 }; m.revenue += d.total_pence; m.jobs += 1; byMake.set(mk, m);
    return { invoice_id: d.id as string | null, cash_id: null as string | null, number: d.number, job_id: d.job_id, ref: j?.ref ?? null, reg: j?.reg ?? d.vehicle_reg, car: [j?.make, j?.model].filter(Boolean).join(" ") || null,
      customer: d.bill_name, category: j?.category ?? null, date: d.issue_date, total: d.total_pence, labour: p.labour, parts_sales: p.parts, parts_cost: p.partsCost, parts_margin: p.parts - p.partsCost, other: p.other, expenses: p.expenses, profit,
      hours: Math.round(hours * 10) / 10, per_hour: hours >= 0.25 ? Math.round(profit / hours) : null, paid: d.paid_pence >= d.total_pence };
  });
  for (const c of cashInRange) {
    const hours = c.job_id && !docByJob.has(c.job_id) ? hoursByJob.get(c.job_id) ?? 0 : 0;
    const profit = cashProfit(c), cat = c.job_category ?? c.category ?? "uncategorised";
    const b = byCategory.get(cat) ?? { revenue: 0, profit: 0, hours: 0, jobs: 0 };
    b.revenue += c.amount_pence; b.profit += profit; b.hours += hours; b.jobs += 1; byCategory.set(cat, b);
    const mk = MAKE_GROUP(c.make);
    const m = byMake.get(mk) ?? { revenue: 0, jobs: 0 }; m.revenue += c.amount_pence; m.jobs += 1; byMake.set(mk, m);
    jobRows.push({ invoice_id: null, cash_id: c.id, number: "Cash", job_id: c.job_id, ref: c.job_ref, reg: c.reg, car: [c.make, c.model].filter(Boolean).join(" ") || null,
      customer: c.description, category: c.job_category ?? c.category, date: c.day, total: c.amount_pence, labour: 0, parts_sales: 0, parts_cost: c.parts_cost_pence,
      parts_margin: 0, other: 0, expenses: expByCash.get(c.id) ?? 0, profit, hours: Math.round(hours * 10) / 10, per_hour: hours >= 0.25 ? Math.round(profit / hours) : null, paid: true });
  }
  jobRows.sort((a, b) => b.date.localeCompare(a.date));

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
      job_expenses: jobExpenses, other_expenses: otherExpenses,
      running_costs: runningCosts, net_profit: grossProfit - runningCosts - otherExpenses,
      hours: Math.round(hoursInRange * 10) / 10, per_hour: invoicedJobHours >= 0.5 ? Math.round(grossProfit / invoicedJobHours) : null,
      cash_jobs: cashTakings, cash_jobs_count: cashInRange.length, cash_vault: vault,
      jobs_done: jobsDone?.n ?? 0, invoices: inRange.length, avg_invoice: inRange.length + cashInRange.length ? Math.round(invoiced / (inRange.length + cashInRange.length)) : 0,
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
    expenses: expenseRows.filter(e => e.day >= from).slice(0, 60),
    expenses_total: expenseRows.filter(e => e.day >= from && e.day <= today).reduce((n, e) => n + e.amount_pence, 0),
    recent_invoices: recentDocs,
    latest_jobs: await latestJobs(env),
    parts_account: await partsAccount(env, today),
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

/** Parts bought from suppliers: every supplier invoice (on a job or not, e.g. cash sales) week by week,
 *  what's been paid off, and what's still owed to each supplier. */
async function partsAccount(env: Ctx["env"], today: string) {
  const weekStart = rangeStart("week", today);
  const first8 = new Date(`${weekStart}T12:00:00Z`); first8.setUTCDate(first8.getUTCDate() - 7 * 7);
  const from = first8.toISOString().slice(0, 10);
  const DAY = "COALESCE(doc_date, substr(created_at, 1, 10))";
  const [bySupplier, paidBy, weekly, invoices, payments] = await Promise.all([
    all<{ supplier: string; invoiced: number; n: number }>(env, `SELECT COALESCE(supplier, 'Supplier') AS supplier, SUM(total_pence) AS invoiced, COUNT(*) AS n FROM supplier_invoices WHERE status != 'failed' AND total_pence IS NOT NULL GROUP BY 1`),
    all<{ supplier: string; paid: number; last_day: string }>(env, "SELECT supplier, SUM(amount_pence) AS paid, MAX(day) AS last_day FROM supplier_payments GROUP BY supplier"),
    all<{ day: string; total: number }>(env, `SELECT ${DAY} AS day, total_pence AS total FROM supplier_invoices WHERE status != 'failed' AND total_pence IS NOT NULL AND ${DAY} >= ?`, from),
    all(env, `SELECT s.id, s.supplier, s.supplier_ref, COALESCE(s.doc_date, substr(s.created_at, 1, 10)) AS day, s.total_pence, s.status, s.reg, s.reg_raw, s.is_credit,
                 j.ref AS job_ref, j.title AS job_title, v.make, v.model, (SELECT e.id FROM expenses e WHERE e.supplier_invoice_id = s.id LIMIT 1) AS expense_id
               FROM supplier_invoices s LEFT JOIN jobs j ON j.id = s.job_id LEFT JOIN vehicles v ON v.id = j.vehicle_id
               WHERE s.status != 'failed' AND s.total_pence IS NOT NULL ORDER BY day DESC, s.created_at DESC LIMIT 1000`),
    all(env, "SELECT id, supplier, day, amount_pence, method, notes FROM supplier_payments ORDER BY day DESC, created_at DESC LIMIT 500"),
  ]);
  const weeks = Array.from({ length: 8 }, (_, i) => { const d = new Date(`${from}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + i * 7); return { week: d.toISOString().slice(0, 10), cost: 0, invoices: 0 }; });
  for (const r of weekly) { const w = [...weeks].reverse().find(x => r.day >= x.week); if (w) { w.cost += r.total; w.invoices += 1; } }
  const names = [...new Set([...bySupplier.map(s => s.supplier), ...paidBy.map(p => p.supplier)])];
  const suppliers = names.map(name => {
    const inv = bySupplier.find(s => s.supplier === name), paid = paidBy.find(p => p.supplier === name);
    return { supplier: name, invoiced: inv?.invoiced ?? 0, invoices: inv?.n ?? 0, paid: paid?.paid ?? 0, owed: (inv?.invoiced ?? 0) - (paid?.paid ?? 0), last_paid: paid?.last_day ?? null };
  }).sort((a, b) => b.owed - a.owed);
  // Grouped by car (reg), newest first; invoices with no reg (workshop supplies) in their own group at the end.
  type Inv = { id: string; reg: string | null; day: string; total_pence: number; job_ref: string | null; job_title: string | null; make: string | null; model: string | null };
  const groups = new Map<string, { reg: string | null; car: string | null; job_ref: string | null; job_title: string | null; total: number; latest: string; invoices: Inv[] }>();
  for (const x of invoices as Inv[]) {
    const key = x.reg || "";
    const g = groups.get(key) ?? { reg: x.reg, car: null, job_ref: null, job_title: null, total: 0, latest: x.day, invoices: [] };
    g.invoices.push(x); g.total += x.total_pence;
    if (x.day > g.latest) g.latest = x.day;
    g.car ||= [x.make, x.model].filter(Boolean).join(" ") || null; g.job_ref ||= x.job_ref; g.job_title ||= x.job_title;
    groups.set(key, g);
  }
  const by_reg = [...groups.values()].sort((a, b) => (a.reg ? 0 : 1) - (b.reg ? 0 : 1) || b.latest.localeCompare(a.latest));
  const invoicedAll = (invoices as Inv[]).reduce((n, x) => n + x.total_pence, 0);
  const paidAll = (payments as { amount_pence: number }[]).reduce((n, p) => n + p.amount_pence, 0);
  return { this_week: weeks[7].cost, this_week_invoices: weeks[7].invoices, last_week: weeks[6].cost, weeks, suppliers,
    owed: suppliers.reduce((n, s) => n + s.owed, 0), invoiced_total: invoicedAll, paid_total: paidAll, by_reg, invoices: (invoices as Inv[]).slice(0, 40), payments };
}

// ---------- payments to parts suppliers ----------
const PAY_SHAPE = { supplier: str({ min: 1, max: 80 }), day: isoDate(), amount_pence: int({ min: 1, max: 100_000_000 }), method: optional(oneOf(["bank", "card", "cash"] as const)), notes: nullable(str({ max: 200 })) };
async function addPayment(ctx: Ctx) {
  const user = userOf(ctx);
  const c = parse(await ctx.body(), PAY_SHAPE);
  const id = newId("spay"), t = now();
  await run(ctx.env, "INSERT INTO supplier_payments (id, supplier, day, amount_pence, method, notes, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, c.supplier, c.day, c.amount_pence, c.method ?? "bank", c.notes ?? null, user.id, t, t);
  await audit(ctx.env, user.id, "supplier_payment.add", "supplier_payment", id, c);
  return json({ payment: await first(ctx.env, "SELECT * FROM supplier_payments WHERE id = ?", id) }, 201);
}
async function updatePayment(ctx: Ctx) {
  const user = userOf(ctx);
  const old = await first<{ id: string }>(ctx.env, "SELECT id FROM supplier_payments WHERE id = ?", ctx.params.id);
  if (!old) throw notFound("Payment");
  const c = parse(await ctx.body(), { ...PAY_SHAPE, supplier: optional(str({ min: 1, max: 80 })), day: optional(isoDate()), amount_pence: optional(int({ min: 1, max: 100_000_000 })) });
  const cols: Record<string, unknown> = { supplier: c.supplier, day: c.day, amount_pence: c.amount_pence, method: c.method, notes: c.notes };
  const keys = Object.keys(cols).filter(k => cols[k] !== undefined);
  if (!keys.length) throw badRequest("Nothing to change.");
  await run(ctx.env, `UPDATE supplier_payments SET ${keys.map(k => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`, ...keys.map(k => cols[k]), now(), old.id);
  await audit(ctx.env, user.id, "supplier_payment.update", "supplier_payment", old.id, cols);
  return json({ payment: await first(ctx.env, "SELECT * FROM supplier_payments WHERE id = ?", old.id) });
}
async function deletePayment(ctx: Ctx) {
  const old = await first<{ id: string; amount_pence: number }>(ctx.env, "SELECT id, amount_pence FROM supplier_payments WHERE id = ?", ctx.params.id);
  if (!old) throw notFound("Payment");
  await run(ctx.env, "DELETE FROM supplier_payments WHERE id = ?", old.id);
  await audit(ctx.env, userOf(ctx).id, "supplier_payment.delete", "supplier_payment", old.id, { amount_pence: old.amount_pence });
  return json({ ok: true });
}

/** The most recently touched jobs, with a cover photo, photo count and hours, for the "Latest jobs" panel. */
async function latestJobs(env: Ctx["env"]) {
  const rows = await all<{ id: string; ref: string; title: string; status: string; category: string | null; scheduled_date: string | null; updated_at: string; created_at: string;
    reg: string | null; make: string | null; model: string | null; year: number | null; customer_name: string | null; photos: number; cover_id: string | null; cover_preview: string | null; seconds: number | null; invoice_id: string | null; invoice_number: string | null; invoice_total: number | null }>(env,
    `SELECT j.id, j.ref, j.title, j.status, j.category, j.scheduled_date, j.updated_at, j.created_at, v.reg, v.make, v.model, v.year, c.name AS customer_name,
       (SELECT COUNT(*) FROM job_files f WHERE f.job_id = j.id AND f.kind = 'photo') AS photos,
       (SELECT f.id FROM job_files f WHERE f.job_id = j.id AND f.kind = 'photo' ORDER BY f.created_at DESC LIMIT 1) AS cover_id,
       (SELECT f.preview_key FROM job_files f WHERE f.job_id = j.id AND f.kind = 'photo' ORDER BY f.created_at DESC LIMIT 1) AS cover_preview,
       (SELECT SUM((julianday(COALESCE(t.ended_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))) - julianday(t.started_at)) * 86400) FROM time_entries t WHERE t.job_id = j.id) AS seconds,
       (SELECT d.id FROM documents d WHERE d.job_id = j.id AND d.kind = 'invoice' AND d.status != 'void' ORDER BY d.issue_date DESC LIMIT 1) AS invoice_id,
       (SELECT d.number FROM documents d WHERE d.job_id = j.id AND d.kind = 'invoice' AND d.status != 'void' ORDER BY d.issue_date DESC LIMIT 1) AS invoice_number,
       (SELECT d.total_pence FROM documents d WHERE d.job_id = j.id AND d.kind = 'invoice' AND d.status != 'void' ORDER BY d.issue_date DESC LIMIT 1) AS invoice_total
     FROM jobs j LEFT JOIN vehicles v ON v.id = j.vehicle_id LEFT JOIN customers c ON c.id = j.customer_id
     WHERE j.status != 'cancelled' ORDER BY j.updated_at DESC LIMIT 10`);
  return rows.map(({ cover_id, cover_preview, seconds, ...r }) => ({ ...r, hours: Math.round(((seconds ?? 0) / 3600) * 10) / 10,
    cover_url: cover_id ? `/api/jobs/${r.id}/files/${cover_id}${cover_preview ? "?v=preview" : ""}` : null }));
}

// ---------- one job's profit, line by line ----------
async function invoiceBreakdown(ctx: Ctx) {
  const { env } = ctx;
  const d = await first<{ id: string; number: string; status: string; job_id: string | null; bill_name: string; vehicle_reg: string | null; issue_date: string; total_pence: number; paid_pence: number }>(env,
    "SELECT id, number, status, job_id, bill_name, vehicle_reg, issue_date, total_pence, paid_pence FROM documents WHERE id = ? AND kind = 'invoice'", ctx.params.id);
  if (!d) throw notFound("Invoice");
  const [lines, job, expenses, time] = await Promise.all([
    all<{ kind: string; description: string; qty: number; unit_pence: number; cost_pence: number | null; markup_pct: number | null }>(env,
      "SELECT kind, description, qty, unit_pence, cost_pence, markup_pct FROM document_lines WHERE document_id = ? ORDER BY position", d.id),
    d.job_id ? first<{ id: string; ref: string; title: string; category: string | null; make: string | null; model: string | null }>(env,
      "SELECT j.id, j.ref, j.title, j.category, v.make, v.model FROM jobs j LEFT JOIN vehicles v ON v.id = j.vehicle_id WHERE j.id = ?", d.job_id) : null,
    all<ExpenseRow>(env, `${EXPENSE_SELECT} WHERE e.document_id = ? ${d.job_id ? "OR (e.document_id IS NULL AND e.job_id = ?)" : ""} ORDER BY e.day`, ...(d.job_id ? [d.id, d.job_id] : [d.id])),
    d.job_id ? all<{ name: string; started_at: string; ended_at: string | null }>(env,
      "SELECT u.name, t.started_at, t.ended_at FROM time_entries t JOIN users u ON u.id = t.user_id WHERE t.job_id = ?", d.job_id) : [],
  ]);
  const out = lines.map(l => {
    const sale = Math.round(l.qty * l.unit_pence);
    const cost = l.kind === "part" ? (l.cost_pence != null ? Math.round(l.qty * l.cost_pence) : Math.round(sale / 1.12)) : 0;
    return { kind: l.kind, title: l.description.split(/\n/)[0], qty: l.qty, sale, cost, cost_known: l.kind !== "part" || l.cost_pence != null, profit: sale - cost };
  });
  const people = new Map<string, number>();
  for (const e of time) people.set(e.name, (people.get(e.name) ?? 0) + Math.max(0, Date.parse(e.ended_at ?? now()) - Date.parse(e.started_at)) / 3.6e6);
  const hours = [...people.values()].reduce((n, h) => n + h, 0);
  const sum = (f: (l: typeof out[number]) => number, kind?: string) => out.filter(l => !kind || l.kind === kind).reduce((n, l) => n + f(l), 0);
  const expTotal = expenses.reduce((n, e) => n + e.amount_pence, 0);
  const profit = sum(l => l.profit) - expTotal;
  return json({
    invoice: d, job, lines: out, expenses,
    totals: { labour: sum(l => l.sale, "labour"), parts_sales: sum(l => l.sale, "part"), parts_cost: sum(l => l.cost, "part"), other: sum(l => l.sale, "other"),
      expenses: expTotal, profit, hours: Math.round(hours * 10) / 10, per_hour: hours >= 0.25 ? Math.round(profit / hours) : null,
      margin_pct: d.total_pence ? Math.round((profit / d.total_pence) * 100) : null },
    people: [...people.entries()].map(([name, h]) => ({ name, hours: Math.round(h * 10) / 10 })),
  });
}

// ---------- expenses typed in by hand ----------
const EXPENSE_CATS = ["parts", "consumables", "tools", "fuel", "vehicle", "software", "marketing", "premises", "other"] as const;
const EXPENSE_SHAPE = { day: isoDate(), description: str({ min: 1, max: 120 }), category: optional(oneOf(EXPENSE_CATS)), amount_pence: int({ min: 0, max: 100_000_000 }),
  job_id: nullable(str({ max: 40 })), document_id: nullable(str({ max: 40 })), notes: nullable(str({ max: 300 })), paid_cash: optional(bool()) };

async function checkLinks(ctx: Ctx, c: { job_id?: string | null; document_id?: string | null }) {
  if (c.job_id && !(await first(ctx.env, "SELECT id FROM jobs WHERE id = ?", c.job_id))) throw badRequest("Pick a job from the list.", { job_id: "Not found." });
  if (c.document_id && !(await first(ctx.env, "SELECT id FROM documents WHERE id = ? AND kind = 'invoice'", c.document_id))) throw badRequest("Pick an invoice from the list.", { document_id: "Not found." });
}

async function listExpenses(ctx: Ctx) {
  const from = ctx.url.searchParams.get("from") || "2000-01-01";
  return json({ expenses: await all(ctx.env, `${EXPENSE_SELECT} WHERE e.day >= ? ORDER BY e.day DESC, e.created_at DESC LIMIT 500`, from) });
}

async function addExpense(ctx: Ctx) {
  const user = userOf(ctx);
  const c = parse(await ctx.body(), EXPENSE_SHAPE);
  await checkLinks(ctx, c);
  const id = newId("exp"), t = now();
  await run(ctx.env, "INSERT INTO expenses (id, day, description, category, amount_pence, job_id, document_id, notes, paid_cash, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, c.day, c.description, c.category ?? "other", c.amount_pence, c.job_id ?? null, c.document_id ?? null, c.notes ?? null, c.paid_cash ? 1 : 0, user.id, t, t);
  await audit(ctx.env, user.id, "expense.add", "expense", id, c);
  return json({ expense: await first(ctx.env, `${EXPENSE_SELECT} WHERE e.id = ?`, id) }, 201);
}

async function updateExpense(ctx: Ctx) {
  const user = userOf(ctx);
  const old = await first<{ id: string }>(ctx.env, "SELECT id FROM expenses WHERE id = ?", ctx.params.id);
  if (!old) throw notFound("Expense");
  const c = parse(await ctx.body(), { ...EXPENSE_SHAPE, day: optional(isoDate()), description: optional(str({ min: 1, max: 120 })), amount_pence: optional(int({ min: 0, max: 100_000_000 })) });
  await checkLinks(ctx, c);
  const cols: Record<string, unknown> = { day: c.day, description: c.description, category: c.category, amount_pence: c.amount_pence, job_id: c.job_id, document_id: c.document_id, notes: c.notes, paid_cash: c.paid_cash === undefined ? undefined : c.paid_cash ? 1 : 0 };
  const keys = Object.keys(cols).filter(k => cols[k] !== undefined);
  if (!keys.length) throw badRequest("Nothing to change.");
  await run(ctx.env, `UPDATE expenses SET ${keys.map(k => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`, ...keys.map(k => cols[k]), now(), old.id);
  await audit(ctx.env, user.id, "expense.update", "expense", old.id, cols);
  return json({ expense: await first(ctx.env, `${EXPENSE_SELECT} WHERE e.id = ?`, old.id) });
}

async function deleteExpense(ctx: Ctx) {
  const old = await first<{ id: string; description: string }>(ctx.env, "SELECT id, description FROM expenses WHERE id = ?", ctx.params.id);
  if (!old) throw notFound("Expense");
  await run(ctx.env, "DELETE FROM expenses WHERE id = ?", old.id);
  await audit(ctx.env, userOf(ctx).id, "expense.delete", "expense", old.id, { description: old.description });
  return json({ ok: true });
}

const reports: Module = {
  name: "reports",
  register(r) {
    r.get("/api/reports/command", command);
    r.post("/api/costs", addCost);
    r.patch("/api/costs/:id", updateCost);
    r.delete("/api/costs/:id", deleteCost);
    r.get("/api/reports/invoice/:id", invoiceBreakdown);
    r.get("/api/expenses", listExpenses);
    r.post("/api/supplier-payments", addPayment);
    r.patch("/api/supplier-payments/:id", updatePayment);
    r.delete("/api/supplier-payments/:id", deletePayment);
    r.post("/api/expenses", addExpense);
    r.patch("/api/expenses/:id", updateExpense);
    r.delete("/api/expenses/:id", deleteExpense);
  },
};
export default reports;

