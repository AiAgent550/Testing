// End-to-end checks for the Command Centre: expenses typed in by hand and one job's profit breakdown.
import { checker, signIn } from "./hubclient.mjs";

const { check, done } = checker("command");
const call = await signIn();

const job = await call("/api/jobs", { method: "POST", body: { title: "Wet belt", reg: "AV54MCC" } });
const J = job.data.job.id;
const inv = await call("/api/documents", { method: "POST", body: { kind: "invoice", job_id: J, bill_name: "Kevin", lines: [
  { kind: "part", description: "Wet belt kit", qty: 1, unit_pence: 11200, cost_pence: 10000, markup_pct: 12 },
  { kind: "labour", description: "Labour", qty: 1, unit_pence: 45000 },
] } });
check("invoice created", inv.status === 201, inv.data);
const I = inv.data.document.id;

const before = await call("/api/reports/command?range=all");
check("command centre loads", before.status === 200 && Array.isArray(before.data.expenses) && before.data.recent_invoices.some(d => d.id === I), before.data);
const row0 = before.data.jobs.find(r => r.invoice_id === I);
check("job profit before expenses", row0.profit === 46200 && row0.parts_cost === 10000, row0);

const bad = await call("/api/expenses", { method: "POST", body: { day: "2026-11-29", description: "", amount_pence: 100 } });
check("expense without description refused", bad.status === 400);
const badLink = await call("/api/expenses", { method: "POST", body: { day: "2026-11-29", description: "X", amount_pence: 100, document_id: "doc_nope" } });
check("expense with unknown invoice refused", badLink.status === 400, badLink.data);

const today = new Date().toISOString().slice(0, 10);
const linked = await call("/api/expenses", { method: "POST", body: { day: today, description: "Sump sealant", category: "consumables", amount_pence: 1200, document_id: I, job_id: J } });
check("expense linked to the invoice", linked.status === 201 && linked.data.expense.doc_number === inv.data.document.number, linked.data);
const general = await call("/api/expenses", { method: "POST", body: { day: today, description: "Fuel", category: "fuel", amount_pence: 5000 } });
check("general expense added", general.status === 201, general.data);

const after = await call("/api/reports/command?range=all");
const row1 = after.data.jobs.find(r => r.invoice_id === I);
check("linked expense comes off the job", row1.profit === 45000 && row1.expenses === 1200, row1);
check("general expense comes off net profit", after.data.kpis.other_expenses === 5000 && after.data.kpis.net_profit === before.data.kpis.net_profit - 1200 - 5000, after.data.kpis);
check("expenses listed with a total", after.data.expenses.length === 2 && after.data.expenses_total === 6200, after.data.expenses_total);

const b = await call(`/api/reports/invoice/${I}`);
check("breakdown totals", b.status === 200 && b.data.totals.labour === 45000 && b.data.totals.parts_cost === 10000 && b.data.totals.expenses === 1200 && b.data.totals.profit === 45000, b.data.totals);
check("breakdown lines", b.data.lines.length === 2 && b.data.lines[0].profit === 1200 && b.data.expenses.length === 1, b.data.lines);

const upd = await call(`/api/expenses/${general.data.expense.id}`, { method: "PATCH", body: { amount_pence: 4000, document_id: I, job_id: J } });
check("expense edited and linked", upd.status === 200 && upd.data.expense.amount_pence === 4000 && upd.data.expense.document_id === I, upd.data);
const b2 = await call(`/api/reports/invoice/${I}`);
check("breakdown follows the edit", b2.data.totals.expenses === 5200, b2.data.totals);
const del = await call(`/api/expenses/${general.data.expense.id}`, { method: "DELETE" });
check("expense deleted", del.status === 200);
const latest = after.data.latest_jobs.find(j => j.id === J);
check("job in latest jobs with its invoice", latest && latest.invoice_id === I && latest.reg === "AV54MCC" && latest.invoice_total === 56200, after.data.latest_jobs);
const missing = await call("/api/reports/invoice/doc_nope");
check("unknown invoice breakdown is 404", missing.status === 404);

// ---- cash ----
const k0 = (await call("/api/reports/command?range=all")).data.kpis;
const cj = await call("/api/cash", { method: "POST", body: { kind: "job", day: today, amount_pence: 20000, description: "Dave, brake pads", category: "service", parts_cost_pence: 6000 } });
check("cash job added", cj.status === 201 && cj.data.balance === 20000, cj.data);
const out = await call("/api/cash", { method: "POST", body: { kind: "out", day: today, amount_pence: 5000, description: "Wages" } });
check("cash taken out", out.status === 201 && out.data.balance === 15000, out.data);
const cexp = await call("/api/expenses", { method: "POST", body: { day: today, description: "Cable ties", amount_pence: 500, paid_cash: true } });
check("expense paid from the vault", cexp.status === 201 && cexp.data.expense.paid_cash === 1, cexp.data);
const inv2 = await call("/api/documents", { method: "POST", body: { kind: "invoice", bill_name: "Cash customer", lines: [{ kind: "labour", description: "Labour", qty: 1, unit_pence: 10000 }] } });
const pc = await call(`/api/documents/${inv2.data.document.id}/paid-cash`, { method: "POST" });
check("invoice paid in cash", pc.status === 200 && pc.data.amount_pence === 10000 && pc.data.balance === 15000 - 500 + 10000, pc.data);
const pc2 = await call(`/api/documents/${inv2.data.document.id}/paid-cash`, { method: "POST" });
check("can't pay twice", pc2.status === 409);
const doc2 = await call(`/api/documents/${inv2.data.document.id}`);
check("invoice now paid", doc2.data.document.status === "paid", doc2.data.document.status);
const v = await call("/api/cash");
check("vault lists every movement", v.data.balance === 24500 && v.data.moves.length === 4, v.data);
const k1 = (await call("/api/reports/command?range=all")).data.kpis;
check("cash job counts in takings and profit", k1.invoiced === k0.invoiced + 20000 + 10000 && k1.cash_jobs === 20000 && k1.cash_vault === 24500, k1);
check("cash job profit after parts", k1.gross_profit === k0.gross_profit + 14000 + 10000, { k0: k0.gross_profit, k1: k1.gross_profit });
const row = (await call("/api/reports/command?range=all")).data.jobs.find(r => r.cash_id === cj.data.entry.id);
check("cash job in the jobs table", row && row.profit === 14000 && row.number === "Cash", row);
const undo = await call(`/api/cash/${v.data.moves.find(m => m.kind === "invoice").id}`, { method: "DELETE" });
const doc3 = await call(`/api/documents/${inv2.data.document.id}`);
check("undoing the cash payment re-opens the invoice", undo.data.balance === 14500 && doc3.data.document.status === "sent" && doc3.data.document.paid_pence === 0, { b: undo.data, s: doc3.data.document.status });

// ---- parts account ----
const pa0 = (await call("/api/reports/command?range=all")).data.parts_account;
check("parts account in the command centre", pa0 && pa0.weeks.length === 8 && typeof pa0.owed === "number", pa0);
const pay = await call("/api/supplier-payments", { method: "POST", body: { supplier: "Network Auto", day: today, amount_pence: 35000, method: "bank" } });
check("payment to supplier recorded", pay.status === 201, pay.data);
const payCash = await call("/api/supplier-payments", { method: "POST", body: { supplier: "Network Auto", day: today, amount_pence: 1000, method: "cash" } });
const pa1 = (await call("/api/reports/command?range=all")).data.parts_account;
const na = pa1.suppliers.find(x => x.supplier === "Network Auto");
check("payments reduce what's owed", na && na.paid === 36000 && pa1.owed === pa0.owed - 36000, pa1.suppliers);
const vault2 = await call("/api/cash");
check("cash payment comes out of the vault", vault2.data.moves.some(m => m.kind === "supplier" && m.signed === -1000), vault2.data.moves.slice(0, 3));
const delPay = await call(`/api/supplier-payments/${payCash.data.payment.id}`, { method: "DELETE" });
check("payment deleted", delPay.status === 200);
done();
