// Parts to approve: supplier invoices emailed to parts@ (or uploaded here), read by AI and matched to a job by
// registration. Check the lines against the PDF, untick anything returned, set the markup and approve: the lines
// become the job's parts and go onto its customer invoice.
//   #/parts          the inbox
//   #/parts/<id>     one supplier invoice
import { api, chip, empty, h, icon, jobTitle, loading, pageHead, plate, segmented, t, tn, toast } from "../core.js";
import { fmtDay, fmtMoney } from "../send.js";

const STATUS = { pending: ["queued", "To approve"], unmatched: ["partial", "Pick the job"], failed: ["failed", "Couldn't read"], approved: ["sent", "Approved"], rejected: ["skipped", "Not on a job"] };
void [t("To approve"), t("Pick the job"), t("Couldn't read"), t("Approved"), t("Not on a job")];
const statusChip = s => chip((STATUS[s] || [s])[0], t((STATUS[s] || [s, s])[1]));
let filter = "open";

export async function render(view, { params, navigate, refreshCounts }) {
  if (params[0]) return renderOne(view, params[0], { navigate, refreshCounts });
  const box = h("div");
  const picker = h("input.sr", { type: "file", accept: "application/pdf,.pdf" });
  const upload = h("label.btn.primary", { style: "cursor:pointer" }, icon("plus"), t("Upload PDF"), picker);
  picker.addEventListener("change", async () => {
    const f = picker.files[0]; picker.value = "";
    if (!f) return;
    upload.setAttribute("aria-busy", "true");
    box.replaceChildren(h("p.hint", t("Reading the invoice…")));
    try {
      const fd = new FormData(); fd.append("file", f, f.name);
      const res = await api("/api/parts/upload", { method: "POST", body: fd });
      toast(res.duplicate ? t("That invoice is already here.") : t("Invoice read."));
      refreshCounts?.();
      if (res.invoice) return navigate(`#/parts/${res.invoice.id}`);
    } catch (err) { toast(err.message, "bad"); }
    finally { upload.removeAttribute("aria-busy"); }
    load();
  });
  const seg = segmented([["open", t("To approve")], ["approved", t("Approved")], ["all", t("All")]], filter, v => { filter = v; load(); });
  view.replaceChildren(
    pageHead(t("Workshop"), t("Parts to approve"), upload),
    h("p.muted.small", { style: "margin:0 0 14px" }, t("Supplier invoices sent to parts@curveperformance.co.uk appear here, matched to the car's job by registration.")),
    h("div.stack", seg.el, box));

  async function load() {
    box.replaceChildren(loading());
    try {
      const { invoices } = await api(`/api/parts?status=${filter}`);
      if (!invoices.length) return box.replaceChildren(empty(filter === "open" ? t("Nothing waiting. New supplier invoices will appear here.") : t("No invoices here."), "box"));
      const row = r => h("a.row", { href: `#/parts/${encodeURIComponent(r.id)}` },
        h("span.title", { style: "display:flex;gap:10px;align-items:center;flex-wrap:wrap" }, r.reg ? plate(r.reg) : null, [r.supplier, r.supplier_ref].filter(Boolean).join(" · ") || r.filename || t("Supplier invoice")),
        r.expense_id ? chip("sent", t("In expenses")) : !r.reg && !r.job_id && r.status === "unmatched" ? chip("partial", t("No reg")) : statusChip(r.status),
        h("span.sub", [fmtDay(r.doc_date || r.created_at.slice(0, 10)), r.total_pence != null ? fmtMoney(r.total_pence) : null,
          r.job_ref ? `${r.job_ref} · ${jobTitle(r.job_title)}` : r.status === "failed" ? r.error : r.reg ? t("No job for this reg yet") : whatsOn(r)].filter(Boolean).join(" · ")));
      // Invoices with no reg on them (brake cleaner, WD40...) aren't for a car: they go under "Others", one tap to expenses.
      const isOther = r => !r.reg && !r.job_id && r.status !== "failed";
      const cars = invoices.filter(r => !isOther(r)), others = invoices.filter(isOther);
      box.replaceChildren(
        cars.length ? h("div.list", cars.map(row)) : null,
        others.length ? h("div.stack", { style: "gap:10px;margin-top:18px" },
          h("h2.h2", t("Others")),
          h("p.muted.small", { style: "margin:0" }, t("No reg on these invoices, so they're not for a car. Workshop supplies like brake cleaner or WD40 go to expenses.")),
          h("div.list", others.map(r => h("div", { style: "display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center" }, row(r),
            r.expense_id || r.status === "approved" ? null : h("button.btn.small", { type: "button", onclick: e => addToExpenses(r, e.currentTarget) }, t("Add to expenses")))))) : null);
    } catch (err) { box.replaceChildren(empty(err.message, "box")); }
  }
  async function addToExpenses(r, btn) {
    btn.disabled = true;
    try { const x = await api(`/api/parts/${encodeURIComponent(r.id)}/expense`, { method: "POST", body: {} }); toast(t("Added to expenses: {amount}.", { amount: fmtMoney(x.amount_pence) })); refreshCounts?.(); load(); }
    catch (err) { toast(err.message, "bad"); btn.disabled = false; }
  }
  function whatsOn(r) {
    const names = (r.lines || []).map(l => l.customer_description || l.description).filter(Boolean);
    return names.length ? names.slice(0, 3).join(", ") + (names.length > 3 ? "…" : "") : t("No reg on the invoice");
  }
  load();
}

async function renderOne(view, id, { navigate, refreshCounts }) {
  const [{ invoice: inv, job, expense }, { jobs }] = await Promise.all([
    api(`/api/parts/${encodeURIComponent(id)}`),
    api("/api/jobs").catch(() => ({ jobs: [] })),
  ]);
  const decided = inv.status === "approved" || inv.status === "rejected";
  const markup = h("input.input", { inputmode: "decimal", value: "12", style: "max-width:90px", disabled: decided });
  const jobSel = h("select.input", { disabled: decided },
    h("option", { value: "" }, t("Pick the job…")),
    jobs.map(j => h("option", { value: j.id, selected: j.id === inv.job_id }, `${j.reg ? `${j.reg} · ` : ""}${j.ref} · ${jobTitle(j.title)}${j.customer_name ? ` · ${j.customer_name}` : ""}`)));
  if (inv.job_id && !jobs.some(j => j.id === inv.job_id) && job) jobSel.append(h("option", { value: job.id, selected: true }, `${job.reg ? `${job.reg} · ` : ""}${job.ref} · ${jobTitle(job.title)}`));

  const rows = inv.lines.map(l => ({ ...l, include: !l.backordered && l.cost_total_pence !== 0, description: l.customer_description }));
  const linesBox = h("div.stack", { style: "gap:8px" });
  const totals = h("div.stack", { style: "gap:4px" });
  function draw() {
    const m = Number(String(markup.value).replace(",", ".")) || 0;
    linesBox.replaceChildren(rows.map(r => {
      const price = Math.round(r.cost_total_pence * (1 + m / 100));
      const desc = h("input.input", { value: r.description, maxlength: 200, disabled: decided || !r.include, oninput: e => { r.description = e.target.value; } });
      return h("div", { style: `display:grid;gap:6px;padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:var(--raise);opacity:${r.include ? 1 : 0.5}` },
        h("label", { style: "display:flex;gap:10px;align-items:center;cursor:pointer" },
          h("input", { type: "checkbox", checked: r.include, disabled: decided || r.backordered || r.cost_total_pence === 0, onchange: e => { r.include = e.target.checked; draw(); } }),
          h("span.muted.small", [`${t("Qty")} ${r.qty}`, r.backordered ? t("Back-ordered, not charged yet") : null].filter(Boolean).join(" · ") || " ")),
        desc,
        h("span.muted.small", `${t("Supplier")}: ${r.part_number ? `${r.part_number} · ` : ""}${inv.lines[r.index].description}`),
        h("div", { style: "display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:14px" },
          h("span.muted", `${t("Our cost (incl. VAT)")} ${fmtMoney(r.cost_total_pence)}`),
          h("strong", `${t("Price")} ${fmtMoney(price)}`)));
    }));
    const inc = rows.filter(r => r.include);
    const cost = inc.reduce((n, r) => n + r.cost_total_pence, 0), price = inc.reduce((n, r) => n + Math.round(r.cost_total_pence * (1 + m / 100)), 0);
    totals.replaceChildren(
      h("div", { style: "display:flex;justify-content:space-between" }, h("span", t("Our cost (incl. VAT)")), h("span", fmtMoney(cost))),
      h("div", { style: "display:flex;justify-content:space-between;font-weight:700" }, h("span", t("Customer price")), h("span", fmtMoney(price))),
      h("div", { style: "display:flex;justify-content:space-between;color:var(--good)" }, h("span", t("Profit")), h("span", fmtMoney(price - cost))),
      inv.total_pence != null ? h("p.muted.small", { style: "margin:0" }, t("Invoice total (incl. VAT): {total}", { total: fmtMoney(inv.total_pence) })) : null);
  }
  markup.addEventListener("input", draw);
  draw();

  const approve = h("button.btn.primary", { type: "button", disabled: decided, onclick: async () => {
    if (!jobSel.value) return toast(t("Pick the job first."), "bad");
    approve.disabled = true;
    try {
      const m = Number(String(markup.value).replace(",", ".")) || 0;
      const { added } = await api(`/api/parts/${encodeURIComponent(id)}/approve`, { method: "POST", body: {
        job_id: jobSel.value, lines: rows.map(r => ({ index: r.index, include: r.include, description: r.description, markup_pct: m })),
      } });
      toast(tn(added, "{n} part added to the job.|{n} parts added to the job."));
      refreshCounts?.();
      navigate(`#/jobs/${jobSel.value}`);
    } catch (err) { toast(err.message, "bad"); approve.disabled = false; }
  } }, icon("plus"), t("Approve and add to job"));
  const EXP = [["consumables", t("Consumables")], ["tools", t("Tools")], ["parts", t("Parts")], ["vehicle", t("Vehicle")], ["other", t("Other")]];
  const expCat = h("select.input", { style: "max-width:180px" }, EXP.map(([v, l]) => h("option", { value: v }, l)));
  const toExpense = h("button.btn", { type: "button", onclick: async () => {
    toExpense.disabled = true;
    try {
      const x = await api(`/api/parts/${encodeURIComponent(id)}/expense`, { method: "POST", body: { category: expCat.value } });
      toast(t("Added to expenses: {amount}.", { amount: fmtMoney(x.amount_pence) })); refreshCounts?.(); navigate("#/parts");
    } catch (err) { toast(err.message, "bad"); toExpense.disabled = false; }
  } }, t("Add to expenses"));
  const expenseCard = expense
    ? h("section.card.stack", h("h2.h2", t("Expenses")), h("p", { style: "margin:0" }, t("In expenses: {what}, {amount}.", { what: expense.description, amount: fmtMoney(expense.amount_pence) })))
    : inv.status === "approved" ? null
    : h("section.card.stack", h("h2.h2", t("Not for a car?")),
        h("p.muted.small", { style: "margin:0" }, t("Workshop supplies (brake cleaner, WD40, gloves...) go to expenses instead of a job. It still counts in the parts account.")),
        h("div", { style: "display:flex;gap:8px;flex-wrap:wrap;align-items:center" }, expCat, toExpense));
  const reject = h("button.btn.ghost", { type: "button", disabled: decided, onclick: async () => {
    if (!confirm(t("Keep this invoice off all jobs (e.g. a cash sale or our own use)? It still counts in the parts account."))) return;
    try { await api(`/api/parts/${encodeURIComponent(id)}/reject`, { method: "POST" }); toast(t("Kept off jobs.")); refreshCounts?.(); navigate("#/parts"); }
    catch (err) { toast(err.message, "bad"); }
  } }, t("Not for a job"));

  view.replaceChildren(
    h("div", { style: "display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px" },
      h("a.btn.small.ghost", { href: "#/parts", style: "padding-left:4px" }, icon("back"), t("Parts to approve")), statusChip(inv.status)),
    pageHead(inv.supplier || t("Supplier invoice"), [inv.supplier_ref, inv.reg].filter(Boolean).join(" · ") || t("Supplier invoice"),
      inv.pdf_url ? h("a.btn", { href: inv.pdf_url, target: "_blank", rel: "noopener" }, icon("invoice"), t("Open PDF")) : null),
    inv.error ? h("p.hint", { style: "margin:0 0 14px" }, inv.error) : null,
    inv.status === "failed" ? null : h("div.grid-2", { style: "align-items:start" },
      h("div.stack",
        h("section.card.stack",
          h("h2.h2", t("Which job")),
          h("p.muted.small", { style: "margin:0" }, [inv.reg_raw ? t("Printed on the invoice: {reg}", { reg: inv.reg_raw }) : null, inv.vehicle_desc, inv.doc_date ? fmtDay(inv.doc_date) : null].filter(Boolean).join(" · ")),
          jobSel),
        h("section.card.stack",
          h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap" },
            h("h2.h2", t("Lines")), h("label", { style: "display:flex;align-items:center;gap:8px" }, h("span.muted.small", t("Markup on parts %")), markup)),
          h("p.muted.small", { style: "margin:0" }, t("Untick anything returned or not used. Descriptions are what the customer sees.")),
          linesBox)),
      h("div.stack",
        h("section.card.stack", h("h2.h2", t("Totals")), totals,
          decided ? h("p.muted.small", { style: "margin:0" }, inv.status === "approved" ? t("Approved {when}.", { when: fmtDay(inv.decided_at.slice(0, 10)) }) : t("Rejected."))
            : h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, approve, reject)),
        expenseCard)),
  );
}
