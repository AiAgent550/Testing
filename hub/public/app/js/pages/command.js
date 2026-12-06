// Command Centre: the business at a glance, built for a big screen (works on a phone too). Earnings, profit,
// profit per hour per job, job types, makes, hours per person, what's happening right now, unpaid invoices,
// recent photos and running costs. Everything comes from the same Hub data as the phone app, live.
import { api, chip, field, fmtNumber, h, icon, jobTitle, plate, segmented, sheet, showFieldErrors, t, toast, translatable } from "../core.js";
import { fmtDay, fmtMoney } from "../send.js";
import { deleteJobSheet } from "./jobs.js";

// Categorical colours for job types (validated for colour-blind separation and 3:1 contrast on the dark panel).
const CAT = {
  service: ["#338ced", "Service"], mechanical: ["#e76624", "Mechanical"], remap: ["#00a888", "Remap"],
  electrical: ["#d28e05", "Electrical"], keys_coding: ["#e24d8b", "Keys & coding"], diagnostics: ["#0aac23", "Diagnostics"],
  other: ["#6b7480", "Other"], uncategorised: ["#4a525c", "No type set"],
};
void [t("No type set")];
const SERIES = { invoiced: "#338ced", profit: "#00a888" };
const COST_CATS = [["tools", "Tools & licences"], ["software", "Software"], ["insurance", "Insurance"], ["premises", "Premises"], ["vehicle", "Vehicle"], ["phone", "Phone"], ["marketing", "Marketing"], ["other", "Other"]];
void [t("Tools & licences"), t("Software"), t("Insurance"), t("Premises"), t("Vehicle"), t("Phone"), t("Marketing")];
const EXP_CATS = [["parts", "Parts"], ["consumables", "Consumables"], ["tools", "Tools"], ["fuel", "Fuel"], ["vehicle", "Vehicle"], ["software", "Software"], ["marketing", "Marketing"], ["premises", "Premises"], ["other", "Other"]];
void [t("Parts"), t("Consumables"), t("Tools"), t("Fuel")];
const PERIODS = [["weekly", "a week"], ["monthly", "a month"], ["yearly", "a year"], ["one_off", "one-off"]];
void [t("a week"), t("a month"), t("a year"), t("one-off")];

let range = (() => { try { return localStorage.getItem("cc-range") || "month"; } catch { return "month"; } })();
const money = p => fmtMoney(p ?? 0).replace(/\.00$/, "");
/** Whole pounds for the big headline numbers ("£23,260"). */
const pounds = p => new Intl.NumberFormat(undefined, { style: "currency", currency: "GBP", maximumFractionDigits: 0 }).format(Math.round((p ?? 0) / 100));
const compact = p => { const v = (p ?? 0) / 100; return Math.abs(v) >= 1000 ? `£${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : `£${Math.round(v)}`; };

export async function render(view, { navigate }) {
  view.classList.add("wide");
  const body = h("div.cc");
  const clock = h("span.cc-clock");
  const seg = segmented([["week", t("Week")], ["month", t("Month")], ["quarter", t("Quarter")], ["year", t("Year")], ["all", t("All")]], range, v => { range = v; try { localStorage.setItem("cc-range", v); } catch {} load(); });
  view.replaceChildren(
    h("div.cc-head",
      h("div", h("p.kicker", "Curve Performance"), h("h1.h1.chrome", t("Command centre"))),
      h("div.cc-head-right", clock, seg.el)),
    body);
  const tip = h("div.cc-tip", { hidden: true, role: "status" });
  document.body.append(tip);

  let data = null, timer = null, tick = null;
  const tickClock = () => { clock.textContent = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date()); };
  tickClock();
  async function load() {
    try { data = await api(`/api/reports/command?range=${range}`); draw(); }
    catch (err) { body.replaceChildren(h("p.hint", err.message)); }
  }
  function draw() {
    const d = data, k = d.kpis;
    body.replaceChildren(
      // ---- headline numbers ----
      h("section.cc-kpis",
        kpi(t("Takings"), pounds(k.invoiced), k.cash_jobs ? t("{invoices} · {cash} cash", { invoices: tn2(k.invoices), cash: money(k.cash_jobs) }) : tn2(k.invoices), spark(d.trend.map(m => m.invoiced), SERIES.invoiced)),
        kpi(t("Collected"), pounds(k.collected), null, spark(d.trend.map(m => m.collected), SERIES.invoiced)),
        kpi(t("Still owed"), pounds(k.outstanding), k.overdue_count ? h("span.cc-bad", "⚠ ", t("{n} overdue · {amount}", { n: k.overdue_count, amount: money(k.overdue_pence) })) : t("Nothing overdue")),
        kpi(t("Profit"), pounds(k.net_profit), t("{gross} from jobs, less {costs} costs and expenses", { gross: money(k.gross_profit), costs: money(k.running_costs + k.other_expenses) }), spark(d.trend.map(m => m.profit), SERIES.profit), k.net_profit < 0),
        kpi(t("Per hour"), k.per_hour == null ? "–" : `${pounds(k.per_hour)}/h`, k.per_hour == null ? t("Start timers on jobs to see this") : t("profit per hour worked")),
        kpi(t("Cash vault"), pounds(k.cash_vault), t("cash in hand"), null, k.cash_vault < 0, () => vaultSheet()),
        kpi(t("Workshop"), `${k.hours} h`, t("{jobs} jobs done · avg {avg}", { jobs: k.jobs_done, avg: money(k.avg_invoice) }))),
      // ---- earnings + now ----
      h("section.cc-row",
        card("cc-span-8", t("Earnings, last 12 months"), legend([[SERIES.invoiced, t("Takings")], [SERIES.profit, t("Profit")]]), trendChart(d.trend)),
        card("cc-span-4", t("Workshop now"), h("span.cc-live", "● ", t("Live")), nowPanel(d.now))),
      // ---- mix ----
      h("section.cc-row",
        card("cc-span-4", t("Profit by job type"), null, catBars(d.by_category)),
        card("cc-span-4", t("Makes"), null, makeBars(d.by_make)),
        card("cc-span-4", t("Hours this week"), null, peoplePanel(d.people))),
      // ---- jobs + money owed ----
      h("section.cc-row",
        card("cc-span-8", t("Jobs: profit per hour"), null, jobsTable(d.jobs)),
        card("cc-span-4", t("Unpaid invoices"), null, unpaid(d.now.unpaid))),
      h("section.cc-row",
        card("cc-span-4", t("Cash vault"), h("button.btn.small", { type: "button", onclick: () => cashSheet(null, { kind: "job" }) }, icon("plus"), t("Cash job")), vaultPanel(k.cash_vault)),
        card("cc-span-4", t("Expenses"), h("button.btn.small", { type: "button", onclick: () => expenseSheet(null) }, icon("plus"), t("Add expense")), expensesPanel(d.expenses, d.expenses_total)),
        card("cc-span-4", t("Running costs and subscriptions"), h("button.btn.small", { type: "button", onclick: () => costSheet(null) }, icon("plus"), t("Add")), costsPanel(d.costs))),
      h("section.cc-row",
        card("cc-span-12", t("Parts account"), h("button.btn.small", { type: "button", onclick: () => paymentSheet(null) }, icon("plus"), t("Record payment")), partsAccountPanel(d.parts_account))),
      h("section.cc-row",
        card("cc-span-12", t("Latest jobs"), h("a.btn.small.ghost", { href: "#/jobs" }, t("All jobs")), latestJobsPanel(d.latest_jobs || []))),
    );
    clearInterval(tick);
    tick = setInterval(() => { tickClock(); body.querySelectorAll("[data-since]").forEach(el => { el.textContent = since(el.dataset.since); }); }, 1000);
  }

  // ---------- building blocks ----------
  function card(cls, title, extra, content) {
    return h("article.cc-card", { class: cls }, h("header.cc-card-head", h("h2", title), extra), content);
  }
  function kpi(label, value, sub, sparkEl, bad, onclick) {
    return h(onclick ? "button.cc-kpi.cc-kpi-btn" : "div.cc-kpi", onclick ? { type: "button", onclick } : {}, h("span.cc-kpi-label", label), h("strong.cc-kpi-value", { class: bad ? "neg" : "" }, value), sub ? h("span.cc-kpi-sub", sub) : null, sparkEl);
  }
  function tn2(n) { return n === 1 ? t("1 invoice") : t("{n} invoices", { n }); }
  function legend(items) { return h("div.cc-legend", items.map(([c, l]) => h("span", h("i", { style: `background:${c}` }), l))); }
  function showTip(e, html) { tip.replaceChildren(...html); tip.hidden = false; const x = Math.min(innerWidth - 240, e.clientX + 14), y = e.clientY + 14; tip.style.left = `${x}px`; tip.style.top = `${y}px`; }
  function hideTip() { tip.hidden = true; }
  const svg = (w, hgt, inner) => { const el = document.createElementNS("http://www.w3.org/2000/svg", "svg"); el.setAttribute("viewBox", `0 0 ${w} ${hgt}`); el.setAttribute("preserveAspectRatio", "none"); el.innerHTML = inner; return el; };

  function spark(values, color) {
    if (!values.some(v => v)) return null;
    const w = 120, hh = 32, max = Math.max(...values, 1), min = Math.min(0, ...values);
    const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${hh - 3 - ((v - min) / (max - min || 1)) * (hh - 6)}`);
    const el = svg(w, hh, `<path d="M${pts.join(" L")}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`);
    el.classList.add("cc-spark"); el.setAttribute("aria-hidden", "true");
    return el;
  }

  /** 12 months: invoiced as bars, profit as a line, one £ axis. Hover a month for both figures. */
  function trendChart(months) {
    const W = 760, H = 260, L = 48, B = 26, T = 10, plotW = W - L - 8, plotH = H - B - T;
    const max = Math.max(1, ...months.map(m => Math.max(m.invoiced, m.profit)));
    const step = niceStep(max / 4), top = Math.ceil(max / step) * step;
    const y = v => T + plotH - (Math.max(0, v) / top) * plotH, bw = plotW / months.length;
    const grid = [0, 1, 2, 3, 4].map(i => { const v = (top / 4) * i; return `<line x1="${L}" x2="${W - 8}" y1="${y(v)}" y2="${y(v)}" stroke="#1a1f27"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end" class="cc-ax">${compact(v)}</text>`; }).join("");
    const bars = months.map((m, i) => { const x = L + i * bw + bw * 0.22, w = bw * 0.56, yy = y(m.invoiced), hh = T + plotH - yy;
      return hh > 0 ? `<path d="M${x},${T + plotH} V${yy + Math.min(4, hh)} Q${x},${yy} ${x + Math.min(4, w / 2)},${yy} H${x + w - Math.min(4, w / 2)} Q${x + w},${yy} ${x + w},${yy + Math.min(4, hh)} V${T + plotH} Z" fill="${SERIES.invoiced}" opacity=".9"/>` : ""; }).join("");
    const line = months.map((m, i) => `${L + i * bw + bw / 2},${y(m.profit)}`).join(" L");
    const dots = months.map((m, i) => m.profit ? `<circle cx="${L + i * bw + bw / 2}" cy="${y(m.profit)}" r="4" fill="${SERIES.profit}" stroke="#090b0e" stroke-width="2"/>` : "").join("");
    const labels = months.map((m, i) => `<text x="${L + i * bw + bw / 2}" y="${H - 8}" text-anchor="middle" class="cc-ax">${new Date(`${m.month}-15T12:00:00Z`).toLocaleDateString(undefined, { month: "short" })}</text>`).join("");
    const hits = months.map((m, i) => `<rect data-i="${i}" x="${L + i * bw}" y="${T}" width="${bw}" height="${plotH}" fill="transparent"/>`).join("");
    const el = svg(W, H, `${grid}${bars}<path d="M${line}" fill="none" stroke="${SERIES.profit}" stroke-width="2" stroke-linejoin="round"/>${dots}${labels}<line class="cc-cross" x1="0" x2="0" y1="${T}" y2="${T + plotH}" stroke="#bfe3ff" stroke-opacity=".35" visibility="hidden"/>${hits}`);
    el.classList.add("cc-chart"); el.setAttribute("role", "img");
    el.setAttribute("aria-label", t("Invoiced and profit per month for the last 12 months"));
    const cross = el.querySelector(".cc-cross");
    el.addEventListener("pointermove", e => {
      const r = e.target.closest?.("rect[data-i]"); if (!r) return;
      const i = Number(r.dataset.i), m = months[i], cx = L + i * bw + bw / 2;
      cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.setAttribute("visibility", "visible");
      showTip(e, [h("strong", new Date(`${m.month}-15T12:00:00Z`).toLocaleDateString(undefined, { month: "long", year: "numeric" })),
        h("span", h("i", { style: `background:${SERIES.invoiced}` }), `${t("Takings")} ${money(m.invoiced)}`),
        h("span", h("i", { style: `background:${SERIES.profit}` }), `${t("Profit")} ${money(m.profit)}`),
        h("span.muted", `${t("Collected")} ${money(m.collected)}`)]);
    });
    el.addEventListener("pointerleave", () => { cross.setAttribute("visibility", "hidden"); hideTip(); });
    const table = h("details.cc-table", h("summary", t("Show as a table")), h("table", h("tr", h("th", t("Month")), h("th", t("Invoiced")), h("th", t("Profit")), h("th", t("Collected"))),
      months.map(m => h("tr", h("td", m.month), h("td", money(m.invoiced)), h("td", money(m.profit)), h("td", money(m.collected))))));
    return h("div", el, months.some(m => m.invoiced) ? null : h("p.cc-empty", t("Invoices made in the Hub show up here.")), table);
  }
  function niceStep(raw) { const p = 10 ** Math.floor(Math.log10(raw || 1)); return [1, 2, 2.5, 5, 10].map(m => m * p).find(s => s >= raw) || p * 10; }

  /** Horizontal bars, one per job type, coloured by type and labelled directly. */
  function catBars(rows) {
    if (!rows.length) return h("p.cc-empty", t("Set a job type on jobs and invoice them to see the split."));
    const max = Math.max(1, ...rows.map(r => r.profit));
    return h("div.cc-bars", rows.map(r => {
      const [color, label] = CAT[r.category] || CAT.other;
      return h("div.cc-bar", { onpointermove: e => showTip(e, [h("strong", t(label)), h("span", `${t("Invoiced")} ${money(r.revenue)}`), h("span", `${t("Profit")} ${money(r.profit)}`), h("span", `${r.hours} h · ${r.jobs} ${t("jobs")}`), r.hours >= 0.5 ? h("span", `${money(Math.round(r.profit / r.hours))}/h`) : null]), onpointerleave: hideTip },
        h("span.cc-bar-label", h("i", { style: `background:${color}` }), t(label)),
        h("span.cc-bar-track", h("span", { style: `width:${Math.max(2, (Math.max(0, r.profit) / max) * 100)}%;background:${color}` })),
        h("span.cc-bar-value", money(r.profit)));
    }));
  }
  function makeBars(rows) {
    if (!rows.length) return h("p.cc-empty", t("No invoiced jobs in this period yet."));
    const total = rows.reduce((n, r) => n + r.revenue, 0) || 1;
    return h("div.cc-bars", rows.map(r => h("div.cc-bar", { onpointermove: e => showTip(e, [h("strong", r.make), h("span", `${money(r.revenue)} · ${r.jobs} ${t("jobs")}`)]), onpointerleave: hideTip },
      h("span.cc-bar-label", r.make), h("span.cc-bar-track", h("span", { style: `width:${Math.max(2, (r.revenue / total) * 100)}%;background:#bfe3ff` })),
      h("span.cc-bar-value", `${Math.round((r.revenue / total) * 100)}%`))));
  }
  function peoplePanel(people) {
    const max = Math.max(1, ...people.flatMap(p => p.days.map(x => x.hours)));
    return h("div.stack", { style: "gap:14px" }, people.map(p => h("div.cc-person",
      h("div", { style: "display:flex;justify-content:space-between;gap:8px" }, h("strong", p.name.split(" ")[0]), h("span.muted", t("{h} h this week", { h: p.hours_week }))),
      h("div.cc-week", p.days.map(x => h("span", { title: `${fmtDay(x.day)} · ${x.hours} h`, onpointermove: e => showTip(e, [h("strong", fmtDay(x.day)), h("span", `${x.hours} h`)]), onpointerleave: hideTip },
        h("i", { style: `height:${Math.max(x.hours ? 6 : 2, (x.hours / max) * 100)}%` }), h("b", new Date(`${x.day}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "narrow" }))))))));
  }
  function nowPanel(n) {
    const status = { open: t("Open"), in_progress: t("In progress"), waiting_parts: t("Waiting for parts") };
    return h("div.stack", { style: "gap:14px" },
      n.running.length
        ? h("div.stack", { style: "gap:8px" }, n.running.map(r => h("a.cc-running", { href: `#/jobs/${r.job_id}` },
          h("span.cc-pulse"), h("span", h("strong", r.user_name.split(" ")[0]), " · ", r.reg ? plate(r.reg) : null, " ", jobTitle(r.title)), h("span.cc-timer", { dataset: { since: r.started_at } }, since(r.started_at)))))
        : h("p.cc-empty", { style: "margin:0" }, t("Nobody's timer is running.")),
      h("div.cc-chips", n.open_jobs.map(o => h("a.cc-chip", { href: "#/jobs" }, h("b", o.n), status[o.status] || o.status)),
        n.parts_waiting.n ? h("a.cc-chip.warn", { href: "#/parts" }, h("b", n.parts_waiting.n), t("parts invoices to approve")) : null),
      h("div.stack", { style: "gap:6px" }, h("span.cc-sub", t("Today")),
        n.today.length ? n.today.map(j => h("a.cc-today", { href: `#/jobs/${j.id}` }, h("span", j.scheduled_time || "—"), j.reg ? plate(j.reg) : null, h("span", jobTitle(j.title)), j.customer_name ? h("span.muted", j.customer_name) : null))
          : h("p.cc-empty", { style: "margin:0" }, t("Nothing booked for today."))));
  }
  function jobsTable(rows) {
    if (!rows.length) return h("p.cc-empty", t("Invoices made in the Hub show up here, with the hours from the job timer."));
    let target = 55; try { target = Number(localStorage.getItem("labour-rate")) || 55; } catch {}
    return h("div.cc-scroll", h("table.cc-grid",
      h("thead", h("tr", h("th", t("Job")), h("th", t("Type")), h("th.num", t("Invoice")), h("th.num", t("Parts margin")), h("th.num", t("Profit")), h("th.num", t("Hours")), h("th.num", t("Per hour")))),
      h("tbody", rows.map(r => {
        const [color, label] = CAT[r.category || "uncategorised"] || CAT.other;
        const good = r.per_hour != null && r.per_hour >= target * 100;
        return h("tr", { onclick: () => (r.cash_id ? openCash(r.cash_id) : breakdown(r.invoice_id)), title: t("See the profit breakdown") },
          h("td", h("div", { style: "display:flex;gap:8px;align-items:center;flex-wrap:wrap" }, r.reg ? plate(r.reg) : null, h("span", r.car || r.customer)), h("span.cc-sub", `${r.cash_id ? `💷 ${t("Cash")}` : r.number} · ${fmtDay(r.date)}${r.paid ? "" : ` · ${t("unpaid")}`}`)),
          h("td", h("span.cc-type", h("i", { style: `background:${color}` }), t(label))),
          h("td.num", money(r.total)), h("td.num", money(r.parts_margin)), h("td.num", money(r.profit)),
          h("td.num", r.hours ? `${r.hours}` : "–"),
          h("td.num", r.per_hour == null ? h("span.muted", "–") : h("span", { class: good ? "cc-good" : "cc-warn" }, good ? "▲ " : "▼ ", `${money(r.per_hour)}`)));
      }))),
      h("p.cc-sub", { style: "margin:8px 0 0" }, t("Tap a job to see where the profit comes from."), " ", t("▲ at or above your hourly rate ({rate}/h), ▼ below. The rate is the one set in Write up labour.", { rate: money(target * 100) })));
  }
  function unpaid(list) {
    if (!list.length) return h("p.cc-empty", t("Everything's paid. 👌"));
    return h("div.stack", { style: "gap:8px" }, list.map(dd => h("div.cc-unpaid-row", h("a.cc-unpaid", { href: `#/invoices/${dd.id}` },
      h("span", h("strong", dd.number), " ", dd.vehicle_reg ? plate(dd.vehicle_reg) : null, h("span.cc-sub", `${dd.bill_name} · ${fmtDay(dd.issue_date)}`)),
      h("span", { class: dd.overdue ? "cc-bad" : "" }, dd.overdue ? "⚠ " : "", money(dd.total_pence - dd.paid_pence))),
      h("button.btn.small.ghost", { type: "button", title: t("Paid in cash"), onclick: () => paidCash(dd) }, "💷"))));
  }
  const STATUS = { open: t("Open"), in_progress: t("In progress"), waiting_parts: t("Waiting for parts"), completed: t("Completed"), cancelled: t("Cancelled") };
  const carName = v => [v?.year, v?.make, v?.model].filter(Boolean).join(" ");
  const hrs = sec => `${Math.round((sec / 3600) * 10) / 10} h`;

  function latestJobsPanel(list) {
    if (!list.length) return h("p.cc-empty", t("Jobs show up here as soon as they're created."));
    return h("div.cc-jobs", list.map(j => {
      const [color, label] = CAT[j.category || "uncategorised"] || CAT.other;
      return h("button.cc-jobcard", { type: "button", onclick: () => jobModal(j.id) },
        h("span.cc-jobcard-img", j.cover_url ? h("img", { src: j.cover_url, alt: "", loading: "lazy" }) : icon("car"), j.photos ? h("b", `${j.photos}`) : null),
        h("span.cc-jobcard-body",
          h("span.cc-jobcard-top", j.reg ? plate(j.reg) : null, chip(j.status, STATUS[j.status] || j.status)),
          h("strong", jobTitle(j.title)),
          h("span.cc-sub", [carName(j), j.customer_name].filter(Boolean).join(" · ") || j.ref),
          h("span.cc-jobcard-foot",
            h("span.cc-type", h("i", { style: `background:${color}` }), t(label)),
            j.hours ? h("span", `${j.hours} h`) : null,
            j.invoice_total != null ? h("span", money(j.invoice_total)) : null)));
    }));
  }

  /** Everything about one job in a big window: car, customer, issue, photos, notes, time, tools, parts, invoice. */
  async function jobModal(jobId) {
    let d, w, p;
    try {
      [d, w, p] = await Promise.all([api(`/api/jobs/${jobId}`), api(`/api/jobs/${jobId}/workshop`).catch(() => null), api(`/api/jobs/${jobId}/parts`).catch(() => null)]);
    } catch (err) { return toast(err.message, "bad"); }
    const j = d.job, v = d.vehicle, c = d.customer;
    const inv = (data?.recent_invoices || []).find(i => i.job_id === jobId);
    const [color, label] = CAT[j.category || "uncategorised"] || CAT.other;
    const kv = (k, val) => val || val === 0 ? h("div.cc-kv", h("span", k), h("span", val)) : null;
    const box = (title, ...kids) => h("section.cc-jm-box", h("h3", title), ...kids);
    const photos = d.files.filter(f => f.kind === "photo"), videos = d.files.filter(f => f.kind === "video");

    const content = h("div.cc-jm",
      h("div.cc-jm-head",
        j.reg || v?.reg ? plate(v?.reg || j.reg) : null,
        chip(j.status, STATUS[j.status] || j.status),
        h("span.cc-type", h("i", { style: `background:${color}` }), t(label)),
        j.scheduled_date ? h("span.cc-sub", t("Booked in {day}", { day: fmtDay(j.scheduled_date) })) : null,
        j.assignee_name ? h("span.cc-sub", t("With {name}", { name: j.assignee_name.split(" ")[0] })) : null),
      h("div.cc-jm-grid",
        h("div.cc-jm-col",
          box(t("Car"),
            v ? h("div.stack", { style: "gap:2px" },
              h("strong", carName(v) || "–"),
              kv(t("Colour"), v.colour), kv(t("Fuel"), v.fuel_type), kv(t("Engine"), v.engine_cc ? `${fmtNumber(v.engine_cc)} cc` : null),
              kv(t("Mileage"), j.mileage ? fmtNumber(j.mileage) : v.last_mileage ? fmtNumber(v.last_mileage) : null),
              kv(t("MOT until"), v.mot_expiry ? fmtDay(v.mot_expiry) : null)) : h("p.cc-sub", { style: "margin:0" }, t("No car on this job."))),
          box(t("Customer"),
            c ? h("div.stack", { style: "gap:2px" }, h("strong", c.name),
              c.phone ? h("a", { href: `tel:${c.phone}` }, c.phone) : null,
              c.email ? h("a", { href: `mailto:${c.email}` }, c.email) : null) : h("p.cc-sub", { style: "margin:0" }, t("No customer on this job."))),
          box(t("Time"),
            w && w.total_seconds ? h("div.stack", { style: "gap:2px" },
              h("strong", hrs(w.total_seconds)),
              w.by_user.map(u => kv(u.name.split(" ")[0], hrs(u.seconds))),
              w.running_others?.length || w.running_mine ? h("span.cc-live", "● ", t("Timer running")) : null)
              : h("p.cc-sub", { style: "margin:0" }, t("No time logged yet.")),
            w?.equipment?.length ? h("p.cc-sub", { style: "margin:8px 0 0" }, t("Tools used"), ": ", w.equipment.map(e => e.name).join(", ")) : null),
          inv ? box(t("Invoice"),
            h("div.stack", { style: "gap:6px" },
              h("strong", inv.number),
              h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" },
                h("button.btn.small", { type: "button", onclick: () => { close(); breakdown(inv.id); } }, t("Profit breakdown")),
                h("button.btn.small.ghost", { type: "button", onclick: () => { close(); navigate(`#/invoices/${inv.id}`); } }, t("Open invoice")))))
            : null),
        h("div.cc-jm-col.wide",
          box(t("What's wrong / what we're doing"),
            h("strong", jobTitle(j.title)),
            j.description ? translatable(j.description) : null),
          photos.length || videos.length ? box(`${t("Photos")} (${photos.length}${videos.length ? ` + ${videos.length} ${t("videos")}` : ""})`,
            h("div.cc-jm-photos", photos.map(f => h("a", { href: f.url, target: "_blank", rel: "noopener" }, h("img", { src: f.thumb_url || f.url, alt: f.caption || "", loading: "lazy" }))),
              videos.map(f => h("a.cc-jm-video", { href: f.url, target: "_blank", rel: "noopener" }, icon("play"), h("span", f.filename || t("Video")))))) : null,
          p && p.parts.length ? box(t("Parts"),
            h("table.cc-bd-table", h("thead", h("tr", h("th", ""), h("th.num", t("Cost")), h("th.num", t("Charged")))),
              h("tbody", p.parts.map(x => h("tr", h("td", x.qty !== 1 ? `${x.qty} × ` : "", x.description), h("td.num", money(Math.round(x.qty * x.cost_pence))), h("td.num", money(Math.round(x.qty * x.price_pence))))),
                h("tr", h("td", h("strong", t("Total"))), h("td.num", money(p.totals.cost_pence)), h("td.num", h("strong", money(p.totals.price_pence)))))),
            p.waiting?.length ? h("p.cc-sub.cc-warn", { style: "margin:6px 0 0" }, t("{n} supplier invoices waiting to be approved", { n: p.waiting.length })) : null) : null,
          box(t("Notes"),
            d.notes.length ? h("div.stack", { style: "gap:10px" }, [...d.notes].reverse().slice(0, 8).map(n => h("div.cc-jm-note",
              h("span.cc-sub", `${(n.author_name || "").split(" ")[0]} · ${fmtDay(n.created_at.slice(0, 10))}`), translatable(n.body))))
              : h("p.cc-sub", { style: "margin:0" }, t("No notes yet."))))));
    const close = sheet(`${j.ref} · ${jobTitle(j.title)}`, content, [
      h("button.btn.danger", { type: "button", onclick: () => { close(); deleteJobSheet(j, v, load); } }, t("Delete job")),
      h("button.btn.primary", { type: "button", onclick: () => { close(); navigate(`#/jobs/${jobId}`); } }, t("Open full job")),
    ]);
    [...document.querySelectorAll(".sheet")].pop()?.classList.add("sheet-wide");
  }

  function costsPanel(costs) {
    const monthly = costs.filter(c => c.active && c.period !== "one_off").reduce((n, c) => n + c.monthly_pence, 0);
    return h("div.stack", { style: "gap:10px" },
      h("p", { style: "margin:0" }, h("strong", money(monthly)), " ", h("span.muted", t("a month · {year} a year", { year: money(monthly * 12) }))),
      costs.length ? h("div.cc-scroll", h("table.cc-grid", h("tbody", costs.map(c => h("tr", { onclick: () => costSheet(c), style: c.active ? "" : "opacity:.45" },
        h("td", h("strong", c.name), h("span.cc-sub", t((COST_CATS.find(x => x[0] === c.category) || [, "Other"])[1]))),
        h("td.num", `${money(c.amount_pence)} ${t((PERIODS.find(p => p[0] === c.period) || [, ""])[1])}`),
        h("td.num", c.next_due ? h("span", { class: c.next_due <= new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10) ? "cc-warn" : "" }, fmtDay(c.next_due)) : h("span.muted", "–")))))))
        : h("p.cc-empty", { style: "margin:0" }, t("Add your tools, licences, insurance, rent, phone and other regular costs to see real profit.")));
  }
  function costSheet(c) {
    const name = h("input.input", { name: "name", maxlength: 80, value: c?.name || "", placeholder: t("e.g. Autodata subscription") });
    const amount = h("input.input", { name: "amount_pence", inputmode: "decimal", value: c ? (c.amount_pence / 100).toFixed(2) : "", placeholder: "0.00" });
    const period = h("select.input", { name: "period" }, PERIODS.map(([v, l]) => h("option", { value: v, selected: (c?.period || "monthly") === v }, t(l))));
    const cat = h("select.input", { name: "category" }, COST_CATS.map(([v, l]) => h("option", { value: v, selected: (c?.category || "other") === v }, t(l))));
    const due = h("input.input", { name: "next_due", type: "date", value: c?.next_due || "" });
    const active = h("input", { type: "checkbox", checked: c ? !!c.active : true });
    const form = h("form.form", { id: "cost-form", novalidate: true }, field(t("What"), name),
      h("div.form-row", field(t("Amount £"), amount), field(t("How often"), period)),
      h("div.form-row", field(t("Type"), cat), field(t("Next payment (optional)"), due)),
      h("label", { style: "display:flex;gap:10px;align-items:center" }, active, t("Still paying for this")));
    const save = h("button.btn.primary", { type: "submit", form: "cost-form" }, t("Save"));
    const del = c ? h("button.btn.danger", { type: "button", onclick: async () => {
      if (!confirm(t("Delete {name}?", { name: c.name }))) return;
      try { await api(`/api/costs/${c.id}`, { method: "DELETE" }); close(); load(); } catch (err) { toast(err.message, "bad"); }
    } }, t("Delete")) : null;
    const close = sheet(c ? c.name : t("Add a running cost"), form, [del, save].filter(Boolean));
    form.addEventListener("submit", async e => {
      e.preventDefault();
      const p = Math.round(Number(amount.value.replace(/[£\s,]/g, "")) * 100);
      if (!name.value.trim()) return showFieldErrors(form, { fields: { name: t("Required.") } });
      if (!Number.isFinite(p) || p < 0) return showFieldErrors(form, { fields: { amount_pence: t("Check this amount.") } });
      const bodyData = { name: name.value.trim(), amount_pence: p, period: period.value, category: cat.value, next_due: due.value || null, active: active.checked };
      try { await api(c ? `/api/costs/${c.id}` : "/api/costs", { method: c ? "PATCH" : "POST", body: bodyData }); close(); toast(t("Saved.")); load(); }
      catch (err) { showFieldErrors(form, err); toast(err.message, "bad"); }
    });
  }
  /** One job's profit: every line's sale, cost and profit, expenses, hours per person. */
  async function breakdown(invoiceId) {
    let b;
    try { b = await api(`/api/reports/invoice/${invoiceId}`); } catch (err) { return toast(err.message, "bad"); }
    const T = b.totals, inv = b.invoice;
    const row = (label, value, cls = "") => h("div.cc-bd-row", { class: cls }, h("span", label), h("span", value));
    const kindLabel = { labour: t("Labour"), part: t("Parts"), other: t("Other") };
    const groups = ["labour", "part", "other"].map(kind => {
      const ls = b.lines.filter(l => l.kind === kind);
      if (!ls.length) return null;
      return h("div.cc-bd-group", h("h3", kindLabel[kind]),
        h("table.cc-bd-table", h("thead", h("tr", h("th", ""), h("th.num", t("Charged")), kind === "part" ? h("th.num", t("Cost")) : null, h("th.num", t("Profit")))),
          h("tbody", ls.map(l => h("tr", h("td", l.qty !== 1 ? `${l.qty} × ` : "", l.title), h("td.num", money(l.sale)),
            kind === "part" ? h("td.num", l.cost_known ? money(l.cost) : h("span.muted", { title: t("Cost not recorded, estimated at 12% markup") }, `~${money(l.cost)}`)) : null,
            h("td.num.cc-good", money(l.profit)))))));
    });
    const expenses = h("div.cc-bd-group", h("h3", t("Expenses on this job")),
      b.expenses.length ? h("table.cc-bd-table", h("tbody", b.expenses.map(e => h("tr", { style: "cursor:pointer", onclick: () => { close(); expenseSheet(e); } },
        h("td", e.description, h("span.cc-sub", fmtDay(e.day))), h("td.num.cc-bad", `−${money(e.amount_pence)}`))))) : h("p.cc-sub", { style: "margin:0" }, t("None yet.")),
      h("button.btn.small", { type: "button", onclick: () => { close(); expenseSheet(null, { document_id: inv.id, job_id: inv.job_id }); } }, icon("plus"), t("Add expense to this job")));
    const content = h("div.cc-bd",
      h("div.cc-bd-hero",
        h("div", h("span.cc-kpi-label", t("Profit")), h("strong.cc-bd-big", { class: T.profit < 0 ? "cc-bad" : "" }, money(T.profit))),
        h("div", h("span.cc-kpi-label", t("Margin")), h("strong.cc-bd-mid", T.margin_pct == null ? "–" : `${T.margin_pct}%`)),
        h("div", h("span.cc-kpi-label", t("Per hour")), h("strong.cc-bd-mid", T.per_hour == null ? "–" : `${money(T.per_hour)}/h`))),
      h("div.cc-bd-sum",
        row(t("Invoice total"), money(inv.total_pence)),
        row(t("Labour"), money(T.labour)),
        row(t("Parts charged"), money(T.parts_sales)),
        row(t("Parts cost"), `−${money(T.parts_cost)}`, "neg"),
        T.other ? row(t("Other"), money(T.other)) : null,
        T.expenses ? row(t("Expenses"), `−${money(T.expenses)}`, "neg") : null,
        row(t("Profit"), money(T.profit), "total"),
        row(t("Hours"), T.hours ? `${T.hours} h${b.people.length ? ` (${b.people.map(p => `${p.name.split(" ")[0]} ${p.hours} h`).join(", ")})` : ""}` : t("No timer on this job"))),
      ...groups, expenses);
    const close = sheet(`${inv.number} · ${inv.bill_name}${inv.vehicle_reg ? ` · ${inv.vehicle_reg}` : ""}`, content, [
      inv.job_id ? h("button.btn", { type: "button", onclick: () => { close(); navigate(`#/jobs/${inv.job_id}`); } }, t("Open job")) : null,
      h("button.btn.primary", { type: "button", onclick: () => { close(); navigate(`#/invoices/${inv.id}`); } }, t("Open invoice")),
    ].filter(Boolean));
  }

  function expensesPanel(list, total) {
    return h("div.stack", { style: "gap:10px" },
      h("p", { style: "margin:0" }, h("strong", money(total)), " ", h("span.muted", t("in this period"))),
      list.length ? h("div.cc-scroll", h("table.cc-grid", h("tbody", list.map(e => h("tr", { onclick: () => expenseSheet(e) },
        h("td", h("strong", e.description), h("span.cc-sub", [fmtDay(e.day), t((EXP_CATS.find(x => x[0] === e.category) || [, "Other"])[1]), e.doc_number ? `${e.doc_number}${e.job_reg ? ` ${e.job_reg}` : ""}` : e.job_ref ? `${e.job_ref}${e.job_reg ? ` ${e.job_reg}` : ""}` : t("General")].join(" · "))),
        h("td.num", e.paid_cash ? "💷 " : "", money(e.amount_pence))))))) 
        : h("p.cc-empty", { style: "margin:0" }, t("Add one-off spending here: tools, consumables, fuel, a part bought for cash. Link it to a job and it comes off that job's profit.")));
  }
  function expenseSheet(e, preset = {}) {
    const today = new Date().toISOString().slice(0, 10);
    const desc = h("input.input", { name: "description", maxlength: 120, value: e?.description || "", placeholder: t("e.g. Brake cleaner, 12 cans") });
    const amount = h("input.input", { name: "amount_pence", inputmode: "decimal", value: e ? (e.amount_pence / 100).toFixed(2) : "", placeholder: "0.00" });
    const day = h("input.input", { name: "day", type: "date", value: e?.day || today });
    const cat = h("select.input", { name: "category" }, EXP_CATS.map(([v, l]) => h("option", { value: v, selected: (e?.category || "other") === v }, t(l))));
    const docId = e ? e.document_id : preset.document_id;
    const invs = [...(data?.recent_invoices || [])];
    if (docId && !invs.some(i => i.id === docId)) invs.unshift({ id: docId, number: e?.doc_number || t("Linked invoice"), bill_name: e?.doc_bill_name || "", vehicle_reg: e?.job_reg || "" });
    const link = h("select.input", { name: "document_id" }, h("option", { value: "" }, t("Not linked (general expense)")),
      invs.map(i => h("option", { value: i.id, selected: i.id === docId }, [i.number, i.vehicle_reg, i.bill_name].filter(Boolean).join(" · "))));
    const notes = h("textarea.input", { name: "notes", rows: 2, maxlength: 300 }, e?.notes || "");
    const fromVault = h("input", { type: "checkbox", checked: !!e?.paid_cash });
    const form = h("form.form", { id: "expense-form", novalidate: true }, field(t("What"), desc),
      h("div.form-row", field(t("Amount £"), amount), field(t("Date"), day)),
      h("div.form-row", field(t("Type"), cat), field(t("Job / invoice"), link)),
      h("label", { style: "display:flex;gap:10px;align-items:center" }, fromVault, t("Paid with cash from the vault")),
      field(t("Notes (optional)"), notes));
    const save = h("button.btn.primary", { type: "submit", form: "expense-form" }, t("Save"));
    const del = e ? h("button.btn.danger", { type: "button", onclick: async () => {
      if (!confirm(t("Delete {name}?", { name: e.description }))) return;
      try { await api(`/api/expenses/${e.id}`, { method: "DELETE" }); close(); load(); } catch (err) { toast(err.message, "bad"); }
    } }, t("Delete")) : null;
    const close = sheet(e ? e.description : t("Add expense"), form, [del, save].filter(Boolean));
    form.addEventListener("submit", async ev => {
      ev.preventDefault();
      const p = Math.round(Number(amount.value.replace(/[£\s,]/g, "")) * 100);
      if (!desc.value.trim()) return showFieldErrors(form, { fields: { description: t("Required.") } });
      if (!amount.value.trim() || !Number.isFinite(p) || p < 0) return showFieldErrors(form, { fields: { amount_pence: t("Check this amount.") } });
      const chosen = invs.find(i => i.id === link.value);
      const bodyData = { description: desc.value.trim(), amount_pence: p, day: day.value || today, category: cat.value, document_id: link.value || null,
        job_id: link.value ? (chosen?.job_id ?? (link.value === preset.document_id ? preset.job_id : e?.job_id) ?? null) : (e && !e.document_id ? e.job_id : null), notes: notes.value.trim() || null, paid_cash: fromVault.checked };
      try { await api(e ? `/api/expenses/${e.id}` : "/api/expenses", { method: e ? "PATCH" : "POST", body: bodyData }); close(); toast(t("Saved.")); load(); }
      catch (err) { showFieldErrors(form, err); toast(err.message, "bad"); }
    });
  }

  // ---------- parts account (what we buy from suppliers and owe them) ----------
  function partsAccountPanel(a) {
    if (!a) return null;
    const max = Math.max(1, ...a.weeks.map(w => w.cost));
    const weekLabel = w => new Date(`${w}T12:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    const bars = h("div.cc-pw-bars", a.weeks.map((w, i) => h("span", {
      onpointermove: e => showTip(e, [h("strong", t("Week of {day}", { day: weekLabel(w.week) })), h("span", money(w.cost)), h("span.muted", t("{n} supplier invoices", { n: w.invoices }))]), onpointerleave: hideTip },
      h("i", { style: `height:${Math.max(w.cost ? 4 : 1, (w.cost / max) * 100)}%;${i === 7 ? "" : "opacity:.55"}` }), h("b", weekLabel(w.week)))));
    const pounds2 = p => fmtMoney(p ?? 0);
    // Statement: every invoice grouped by car, a total per car, then all totals, minus payments, = what we owe.
    const statement = h("div.cc-st",
      a.by_reg.length ? a.by_reg.map(g => h("div.cc-st-group",
        h("div.cc-st-head",
          g.reg ? plate(g.reg) : h("strong", t("No reg (workshop supplies)")),
          h("span.cc-sub", [g.car, g.job_ref ? `${g.job_ref} · ${jobTitle(g.job_title)}` : g.reg ? t("no job yet") : null].filter(Boolean).join(" · "))),
        g.invoices.map(x => h("button.cc-st-line", { type: "button", onclick: () => supplierInvoiceModal(x.id) },
          h("span", x.supplier_ref || t("Invoice"), h("span.cc-sub", ` ${fmtDay(x.day)}${x.expense_id ? ` · ${t("in expenses")}` : ""}`)), h("span", pounds2(x.total_pence)))),
        h("div.cc-st-total", h("span", t("Total")), h("strong", pounds2(g.total)))))
        : h("p.cc-empty", { style: "margin:0" }, t("Supplier invoices emailed to parts@ show up here.")),
      a.payments.length ? h("div.cc-st-group",
        h("div.cc-st-head", h("strong", t("Payments"))),
        a.payments.map(p => h("button.cc-st-line", { type: "button", onclick: () => paymentSheet(p) },
          h("span", t("Paid {supplier}", { supplier: p.supplier }), h("span.cc-sub", ` ${fmtDay(p.day)} · ${{ bank: t("Bank"), card: t("Card"), cash: t("Cash") }[p.method]}${p.notes ? ` · ${p.notes}` : ""}`)),
          h("span.cc-good", `−${pounds2(p.amount_pence)}`)))) : null);
    const summary = h("div.cc-st-sum",
      h("div", h("span", t("All invoices")), h("strong", pounds2(a.invoiced_total))),
      h("div", h("span", t("Paid off")), h("strong.cc-good", `−${pounds2(a.paid_total)}`)),
      h("div.owed", h("span", t("We owe")), h("strong", { class: a.owed > 0 ? "cc-warn" : "cc-good" }, pounds2(a.owed))));
    return h("div.cc-pa",
      h("div.cc-pa-col",
        h("div.cc-pa-hero", h("span.cc-kpi-label", t("Parts this week")), h("strong", money(a.this_week)),
          h("span.cc-sub", t("{n} invoices · last week {last}", { n: a.this_week_invoices, last: money(a.last_week) }))),
        bars,
        summary,
        a.suppliers.length > 1 ? h("div.stack", { style: "gap:8px" }, a.suppliers.map(sp => h("div.cc-pa-sup",
          h("div", h("strong", sp.supplier), h("span.cc-sub", t("{invoiced} bought · {paid} paid", { invoiced: money(sp.invoiced), paid: money(sp.paid) }))),
          h("div", { style: "display:grid;justify-items:end;gap:4px" }, h("strong", { class: sp.owed > 0 ? "cc-warn" : "cc-good" }, money(sp.owed)),
            h("button.btn.small.ghost", { type: "button", onclick: () => paymentSheet(null, sp.supplier) }, t("Pay off")))))) : null),
      h("div.cc-pa-col.wide", statement));
  }

  /** One supplier invoice in a window over the panel: what's on it, what it cost, where it went. */
  async function supplierInvoiceModal(id) {
    let r;
    try { r = await api(`/api/parts/${id}`); } catch (err) { return toast(err.message, "bad"); }
    const inv = r.invoice, job = r.job, pounds2 = p => fmtMoney(p ?? 0);
    const where = r.expense ? t("In expenses: {what}, {amount}.", { what: r.expense.description, amount: pounds2(r.expense.amount_pence) })
      : job ? `${job.ref} · ${jobTitle(job.title)}${job.customer_name ? ` · ${job.customer_name}` : ""}`
      : inv.reg ? t("No job for this reg yet") : t("No reg on the invoice");
    const STATUS_TXT = { pending: t("To approve"), unmatched: t("Pick the job"), approved: t("Approved"), rejected: t("Not on a job"), failed: t("Couldn't read") };
    const content = h("div.stack", { style: "gap:14px" },
      h("div.cc-jm-head", inv.reg ? plate(inv.reg) : null, chip(inv.status === "approved" ? "sent" : inv.status === "rejected" ? "skipped" : "partial", r.expense ? t("In expenses") : STATUS_TXT[inv.status] || inv.status),
        h("span.cc-sub", [inv.doc_date ? fmtDay(inv.doc_date) : null, inv.vehicle_desc].filter(Boolean).join(" · "))),
      h("div.cc-bd-sum", h("div.cc-bd-row", h("span", t("Job / invoice")), h("span", { style: "font-family:inherit;white-space:normal" }, where))),
      inv.lines.length ? h("table.cc-bd-table",
        h("thead", h("tr", h("th", ""), h("th.num", t("Qty")), h("th.num", t("Our cost (incl. VAT)")))),
        h("tbody", inv.lines.map(l => h("tr", { style: l.backordered ? "opacity:.5" : "" },
          h("td", l.customer_description || l.description, l.part_number ? h("span.cc-sub", `${l.part_number} · ${l.description}`) : null, l.backordered ? h("span.cc-sub", t("Back-ordered, not charged yet")) : null),
          h("td.num", `${l.qty}`), h("td.num", pounds2(l.cost_total_pence))))),
        h("tfoot", h("tr", h("td", h("strong", t("Total"))), h("td", ""), h("td.num", h("strong", pounds2(inv.total_pence))))))
        : h("p.cc-sub", { style: "margin:0" }, t("Invoice total (incl. VAT): {total}", { total: pounds2(inv.total_pence) })),
      inv.error ? h("p.hint", { style: "margin:0" }, inv.error) : null);
    const canExpense = !r.expense && inv.status !== "approved" && !inv.reg && !job;
    const close = sheet(`${inv.supplier || t("Supplier invoice")} · ${inv.supplier_ref || ""}`, content, [
      inv.pdf_url ? h("a.btn", { href: inv.pdf_url, target: "_blank", rel: "noopener" }, icon("invoice"), t("Open PDF")) : null,
      canExpense ? h("button.btn", { type: "button", onclick: async e => {
        e.currentTarget.disabled = true;
        try { const x = await api(`/api/parts/${id}/expense`, { method: "POST", body: {} }); toast(t("Added to expenses: {amount}.", { amount: pounds2(x.amount_pence) })); close(); load(); }
        catch (err) { toast(err.message, "bad"); e.currentTarget.disabled = false; }
      } }, t("Add to expenses")) : null,
      job ? h("button.btn", { type: "button", onclick: () => { close(); jobModal(job.id); } }, t("Open job")) : null,
      inv.status === "pending" || inv.status === "unmatched" ? h("button.btn.primary", { type: "button", onclick: () => { close(); navigate(`#/parts/${id}`); } }, t("Check and approve")) : null,
    ].filter(Boolean));
    [...document.querySelectorAll(".sheet")].pop()?.classList.add("sheet-wide");
  }

  function paymentSheet(p, supplierName) {
    const suppliers = (data?.parts_account?.suppliers || []).map(x => x.supplier);
    const owedFor = name => (data?.parts_account?.suppliers || []).find(x => x.supplier === name)?.owed || 0;
    const supplier = h("input.input", { name: "supplier", maxlength: 80, value: p?.supplier || supplierName || suppliers[0] || "Network Auto", list: "cc-suppliers" });
    const list = h("datalist", { id: "cc-suppliers" }, suppliers.map(x => h("option", { value: x })));
    const amount = h("input.input", { name: "amount_pence", inputmode: "decimal", value: p ? (p.amount_pence / 100).toFixed(2) : "", placeholder: "0.00" });
    const quick = h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, [350, 500, 700].map(v => h("button.btn.small.ghost", { type: "button", onclick: () => { amount.value = v.toFixed(2); } }, `£${v}`)),
      h("button.btn.small.ghost", { type: "button", onclick: () => { const o = owedFor(supplier.value.trim()); if (o > 0) amount.value = (o / 100).toFixed(2); } }, t("All owed")));
    const day = h("input.input", { name: "day", type: "date", value: p?.day || new Date().toISOString().slice(0, 10) });
    const method = h("select.input", { name: "method" }, [["bank", t("Bank")], ["card", t("Card")], ["cash", t("Cash (from the vault)")]].map(([v, l]) => h("option", { value: v, selected: (p?.method || "bank") === v }, l)));
    const notes = h("input.input", { name: "notes", maxlength: 200, value: p?.notes || "", placeholder: t("e.g. Statement November") });
    const form = h("form.form", { id: "pay-form", novalidate: true }, field(t("Supplier"), supplier), list,
      h("div.form-row", field(t("Amount £"), amount), field(t("Date"), day)), quick,
      h("div.form-row", field(t("Paid by"), method), field(t("Notes (optional)"), notes)));
    const save = h("button.btn.primary", { type: "submit", form: "pay-form" }, t("Save"));
    const del = p ? h("button.btn.danger", { type: "button", onclick: async () => {
      if (!confirm(t("Delete this payment?"))) return;
      try { await api(`/api/supplier-payments/${p.id}`, { method: "DELETE" }); close(); load(); } catch (err) { toast(err.message, "bad"); }
    } }, t("Delete")) : null;
    const close = sheet(p ? t("Payment to {supplier}", { supplier: p.supplier }) : t("Record payment"), form, [del, save].filter(Boolean));
    form.addEventListener("submit", async ev => {
      ev.preventDefault();
      const pence = Math.round(Number(amount.value.replace(/[£\s,]/g, "")) * 100);
      if (!supplier.value.trim()) return showFieldErrors(form, { fields: { supplier: t("Required.") } });
      if (!Number.isFinite(pence) || pence <= 0) return showFieldErrors(form, { fields: { amount_pence: t("Check this amount.") } });
      const bodyData = { supplier: supplier.value.trim(), amount_pence: pence, day: day.value, method: method.value, notes: notes.value.trim() || null };
      try { await api(p ? `/api/supplier-payments/${p.id}` : "/api/supplier-payments", { method: p ? "PATCH" : "POST", body: bodyData }); close(); toast(t("Saved.")); load(); }
      catch (err) { showFieldErrors(form, err); toast(err.message, "bad"); }
    });
  }

  // ---------- cash ----------
  const CASH_KINDS = [["job", t("Cash job")], ["in", t("Put in")], ["out", t("Take out")], ["banked", t("Paid into bank")]];
  const CASH_LABEL = { job: t("Cash job"), invoice: t("Invoice paid in cash"), in: t("Put in"), out: t("Taken out"), banked: t("Paid into bank"), expense: t("Expense"), supplier: t("Paid supplier") };
  const signed = n => `${n >= 0 ? "+" : "−"}${money(Math.abs(n))}`;

  function vaultPanel(balance) {
    return h("div.stack", { style: "gap:12px" },
      h("button.cc-vault", { type: "button", onclick: () => vaultSheet() },
        h("span.cc-kpi-label", t("Cash in hand")), h("strong", { class: balance < 0 ? "cc-bad" : "" }, money(balance)), h("span.cc-sub", t("Tap to see every movement"))),
      h("div.cc-vault-actions",
        h("button.btn.small", { type: "button", onclick: () => cashSheet(null, { kind: "in" }) }, t("Put in")),
        h("button.btn.small", { type: "button", onclick: () => cashSheet(null, { kind: "out" }) }, t("Take out")),
        h("button.btn.small", { type: "button", onclick: () => cashSheet(null, { kind: "banked" }) }, t("Paid into bank"))),
      h("p.cc-sub", { style: "margin:0" }, t("Invoices marked 💷 paid in cash and expenses paid from the vault update it too.")));
  }

  async function vaultSheet() {
    let v; try { v = await api("/api/cash"); } catch (err) { return toast(err.message, "bad"); }
    const content = h("div.stack", { style: "gap:14px" },
      h("div.cc-bd-hero",
        h("div", h("span.cc-kpi-label", t("Cash in hand")), h("strong.cc-bd-big", { class: v.balance < 0 ? "cc-bad" : "" }, money(v.balance))),
        h("div", h("span.cc-kpi-label", t("In this month")), h("strong.cc-bd-mid", money(v.month.in))),
        h("div", h("span.cc-kpi-label", t("Out this month")), h("strong.cc-bd-mid", money(v.month.out)))),
      v.moves.length ? h("table.cc-bd-table", h("tbody", v.moves.map(m => h("tr", { style: "cursor:pointer", onclick: () => { close(); m.source === "expense" ? expenseSheet({ ...m, job_reg: m.reg }) : m.source === "supplier" ? paymentSheet({ ...m, method: "cash" }) : cashSheet(m); } },
        h("td", h("strong", m.description), h("span.cc-sub", [fmtDay(m.day), CASH_LABEL[m.kind] || m.kind, m.reg].filter(Boolean).join(" · "))),
        h("td.num", { class: m.signed >= 0 ? "cc-good" : "cc-bad" }, signed(m.signed))))))
        : h("p.cc-empty", t("No cash yet. Add a cash job or put cash in to start.")));
    const close = sheet(t("Cash vault"), content, [
      h("button.btn", { type: "button", onclick: () => { close(); cashSheet(null, { kind: "out" }); } }, t("Take out")),
      h("button.btn.primary", { type: "button", onclick: () => { close(); cashSheet(null, { kind: "job" }); } }, icon("plus"), t("Cash job")),
    ]);
  }

  async function openCash(id) {
    try { const v = await api("/api/cash"); const m = v.moves.find(x => x.id === id); if (m) cashSheet(m); } catch (err) { toast(err.message, "bad"); }
  }

  async function paidCash(dd) {
    if (!confirm(t("Mark {number} as paid in cash ({amount})? The cash goes into the vault.", { number: dd.number, amount: money(dd.total_pence - dd.paid_pence) }))) return;
    try { await api(`/api/documents/${dd.id}/paid-cash`, { method: "POST" }); toast(t("Paid in cash. Added to the vault.")); load(); } catch (err) { toast(err.message, "bad"); }
  }

  async function cashSheet(e, preset = {}) {
    if (e?.kind === "invoice") {
      const close = sheet(e.description, h("div.stack", { style: "gap:10px" },
        h("p", { style: "margin:0" }, t("{amount} paid in cash on {day}.", { amount: money(e.amount_pence), day: fmtDay(e.day) })),
        h("p.cc-sub", { style: "margin:0" }, t("Deleting this puts the invoice back to unpaid and takes the cash out of the vault."))), [
        h("button.btn.danger", { type: "button", onclick: async () => {
          if (!confirm(t("Undo this cash payment?"))) return;
          try { await api(`/api/cash/${e.id}`, { method: "DELETE" }); close(); load(); } catch (err) { toast(err.message, "bad"); }
        } }, t("Undo payment")),
        h("button.btn.primary", { type: "button", onclick: () => { close(); navigate(`#/invoices/${e.document_id}`); } }, t("Open invoice"))]);
      return;
    }
    let jobs = [];
    try { jobs = (await api("/api/jobs")).jobs || []; } catch {}
    const today = new Date().toISOString().slice(0, 10);
    let kind = e?.kind || preset.kind || "job";
    const seg = segmented(CASH_KINDS, kind, v => { kind = v; sync(); });
    const desc = h("input.input", { name: "description", maxlength: 160, value: e?.description || "" });
    const amount = h("input.input", { name: "amount_pence", inputmode: "decimal", value: e ? (e.amount_pence / 100).toFixed(2) : "", placeholder: "0.00" });
    const day = h("input.input", { name: "day", type: "date", value: e?.day || today });
    const cat = h("select.input", { name: "category" }, Object.entries(CAT).filter(([k]) => k !== "uncategorised").map(([v, [, l]]) => h("option", { value: v, selected: (e?.category || "mechanical") === v }, t(l))));
    const partsCost = h("input.input", { name: "parts_cost_pence", inputmode: "decimal", value: e?.parts_cost_pence ? (e.parts_cost_pence / 100).toFixed(2) : "", placeholder: "0.00" });
    const job = h("select.input", { name: "job_id" }, h("option", { value: "" }, t("No job")),
      jobs.map(j => h("option", { value: j.id, selected: j.id === e?.job_id }, [j.ref, j.reg, jobTitle(j.title)].filter(Boolean).join(" · "))));
    const jobOnly = h("div.stack", { style: "gap:14px" },
      h("div.form-row", field(t("Job type"), cat), field(t("Parts cost £ (what we paid)"), partsCost)),
      field(t("Link to a job (optional)"), job));
    const form = h("form.form", { id: "cash-form", novalidate: true }, seg.el, field(t("What"), desc),
      h("div.form-row", field(t("Amount £"), amount), field(t("Date"), day)), jobOnly);
    function sync() {
      jobOnly.hidden = kind !== "job";
      desc.placeholder = { job: t("e.g. Dave, Golf brake pads"), in: t("e.g. Float for the till"), out: t("e.g. Wages, Krzysztof"), banked: t("e.g. Paid in at the bank") }[kind];
    }
    sync();
    const save = h("button.btn.primary", { type: "submit", form: "cash-form" }, t("Save"));
    const del = e ? h("button.btn.danger", { type: "button", onclick: async () => {
      if (!confirm(t("Delete {name}?", { name: e.description }))) return;
      try { await api(`/api/cash/${e.id}`, { method: "DELETE" }); close(); load(); } catch (err) { toast(err.message, "bad"); }
    } }, t("Delete")) : null;
    const close = sheet(e ? e.description : t("Cash vault"), form, [del, save].filter(Boolean));
    const pence = el => Math.round(Number(el.value.replace(/[£\s,]/g, "") || 0) * 100);
    form.addEventListener("submit", async ev => {
      ev.preventDefault();
      const p = pence(amount);
      if (!desc.value.trim()) return showFieldErrors(form, { fields: { description: t("Required.") } });
      if (!Number.isFinite(p) || p <= 0) return showFieldErrors(form, { fields: { amount_pence: t("Check this amount.") } });
      const bodyData = { kind, description: desc.value.trim(), amount_pence: p, day: day.value || today,
        category: kind === "job" ? cat.value : null, parts_cost_pence: kind === "job" ? Math.max(0, pence(partsCost)) : 0, job_id: kind === "job" ? job.value || null : null };
      try { await api(e ? `/api/cash/${e.id}` : "/api/cash", { method: e ? "PATCH" : "POST", body: bodyData }); close(); toast(t("Saved.")); load(); }
      catch (err) { showFieldErrors(form, err); toast(err.message, "bad"); }
    });
  }

  function since(iso) { const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000)); return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`; }

  await load();
  timer = setInterval(() => { if (document.visibilityState === "visible") load(); }, 60_000);
  return () => { clearInterval(timer); clearInterval(tick); tip.remove(); view.classList.remove("wide"); };
}
