// Jobs: the workshop's job cards. Built for a phone in the workshop first:
// big targets, the plate up top, status as large buttons, camera/gallery/video upload, invoices, emails to the customer and "Ask AI".
import {
  api, chip, empty, field, fmtAgo, fmtPhone, formatReg, h, icon, loading, pageHead, plate, segmented, sheet, showFieldErrors, t, tn, toast, translatable, N_, jobTitle,
} from "../core.js";
import { fmtSize, isVideo, uploadPhoto, uploadVideo } from "../media.js";
import { carName, carSpec, vehiclePanel, vehicleChips } from "../vehicle.js";
import { dayLong, flagLabel, flagToggles, scheduleFields, scheduleNoteText } from "../schedule.js";
import { docChip, fmtDay, fmtMoney, sendSheet, toPence } from "../send.js";
import { REG_OUTCOME, customerBlock, regField } from "../edit.js";

const STATUS_LABELS = { open: t("Open"), in_progress: t("In progress"), waiting_parts: t("Waiting for parts"), completed: t("Completed"), cancelled: t("Cancelled") };
const MOVED = {
  open: t("Job moved back to open."), in_progress: t("Job in progress."), waiting_parts: t("Job waiting for parts."),
  completed: t("Job completed."), cancelled: t("Job cancelled."),
};
const CONFIDENCE = { high: t("High confidence"), medium: t("Medium confidence"), low: t("Low confidence") };
const NEXT = {
  open: ["in_progress", "cancelled"],
  in_progress: ["waiting_parts", "completed", "open"],
  waiting_parts: ["in_progress", "cancelled"],
  completed: ["in_progress"],
  cancelled: [],
};
const ACTION_LABELS = {
  in_progress: from => (from === "open" ? t("Start work") : from === "completed" ? t("Reopen job") : t("Back to work")),
  waiting_parts: () => t("Waiting for parts"),
  completed: () => t("Mark complete"),
  open: () => t("Back to open"),
  cancelled: () => t("Cancel job"),
};

let listFilter = "open";

export async function render(view, { params, navigate, refreshCounts }) {
  if (params[0]) return renderDetail(view, params[0], { navigate, refreshCounts });
  return renderList(view, { navigate });
}

// ---------- helpers ----------
const titleCase = s => (s ? String(s).toLowerCase().replace(/(^|[\s-])([a-z])/g, (_, a, b) => a + b.toUpperCase()) : "");
function carLine(v, withFuel = false) {
  if (!v) return "";
  const parts = [v.year, v.make, v.model].filter(Boolean); // the Hub stores names already tidied ("Mercedes-Benz", "AMG GT")
  if (withFuel && v.fuel_type) parts.push(`· ${t(titleCase(v.fuel_type))}`);
  return parts.join(" ");
}
const statusChip = s => chip(s, STATUS_LABELS[s] || s);
const listStyle = "margin:0;padding-left:20px;display:grid;gap:6px";
function sectionTitle(text, iconName) {
  const art = iconName ? icon(iconName) : null;
  if (art) art.style.cssText = "width:20px;height:20px;flex:none"; // stays small when a longer (e.g. Polish) title wraps
  return h("h2.h2", { style: "display:flex;align-items:center;gap:10px" }, art, text);
}
// Fuel types and tool names that come from the server, listed so they get Polish entries.
N_("Petrol"); N_("Diesel"); N_("Electricity"); N_("Hybrid electric"); N_("Gas bi-fuel"); N_("Workshop diagnostics");

// ---------- list ----------
async function renderList(view, { navigate }) {
  const box = h("div");
  const seg = segmented([["open", t("Open")], ["mine", t("Mine")], ["completed", t("Completed")]], listFilter, v => { listFilter = v; load(); });
  const newBtn = h("button.btn.primary", { type: "button", onclick: () => newJobSheet(navigate) }, icon("plus"), t("New job"));
  view.replaceChildren(pageHead(t("Workshop"), t("Jobs"), newBtn), h("div.stack", seg.el, box));

  let seq = 0;
  async function load() {
    const mine = ++seq;
    box.replaceChildren(loading());
    const q = listFilter === "completed" ? "status=completed" : listFilter === "mine" ? "status=active&mine=1" : "status=active";
    try {
      const { jobs } = await api(`/api/jobs?${q}`);
      if (mine !== seq) return;
      if (!jobs.length) {
        const text = listFilter === "completed" ? t("No completed jobs yet.") : listFilter === "mine" ? t("Nothing assigned to you right now.") : t("No open jobs. Nice.");
        box.replaceChildren(empty(text, "jobs", listFilter === "open" ? h("button.btn", { type: "button", onclick: () => newJobSheet(navigate) }, icon("plus"), t("New job")) : null));
        return;
      }
      box.replaceChildren(h("div.list", jobs.map(jobRow)));
    } catch (err) {
      if (mine === seq) box.replaceChildren(empty(err.message, "jobs"));
    }
  }
  load();
}

function jobRow(j) {
  const car = carLine(j);
  const flags = (() => { try { return JSON.parse(j.flags || "[]"); } catch { return []; } })();
  const sub = [j.reg ? jobTitle(j.title) : null, j.customer_name, j.scheduled_date ? dayLong(j.scheduled_date) : null, ...flags.map(flagLabel), j.ref, j.assignee_name ? t("with {name}", { name: j.assignee_name.split(" ")[0] }) : null].filter(Boolean).join(" · ");
  return h("a.row", { href: `#/jobs/${encodeURIComponent(j.id)}` },
    h("span.title", { style: "display:flex;align-items:center;gap:10px;flex-wrap:wrap" },
      j.reg ? plate(j.reg) : null, h("span", j.reg ? (car || t("Car details not looked up")) : jobTitle(j.title))),
    statusChip(j.status),
    h("span.sub", sub),
  );
}

function newJobSheet(navigate) {
  const form = h("form.form",
    field(t("What's the job?"), h("input.input", { name: "title", required: true, maxlength: 200, placeholder: t("e.g. Spare key, ELV fault, Stage 1") })),
    field(t("Registration"), h("input.input.reg", { name: "reg", maxlength: 10, autocapitalize: "characters", autocomplete: "off", spellcheck: "false", placeholder: "AB12 CDE" }), t("Optional. Links the car if it's already in the Hub.")),
    field(t("Issue"), h("textarea.input", { name: "description", rows: 4, maxlength: 4000, placeholder: t("What the customer said, symptoms, fault codes") })),
  );
  // Look the car up as soon as the reg is typed, so it's clear it's the right one before the job is made.
  const regInput = form.querySelector('[name="reg"]');
  const preview = h("div.stack", { style: "gap:8px", hidden: true });
  regInput.closest(".field").after(preview);
  let lookupSeq = 0;
  regInput.addEventListener("change", async () => {
    const r = regInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const mine = ++lookupSeq;
    if (r.length < 2) { preview.hidden = true; return; }
    preview.hidden = false;
    preview.replaceChildren(h("span.muted.small", t("Checking with DVLA…")));
    try {
      const { lookup } = await api(`/api/vehicles/lookup/${encodeURIComponent(r)}`);
      if (mine !== lookupSeq) return;
      if (!lookup.found) { preview.replaceChildren(h("p.hint", { style: "margin:0" }, t("DVLA has no record of {reg}. Check the registration.", { reg: formatReg(r) }))); return; }
      const v = { ...lookup, reg: r };
      preview.replaceChildren(
        h("div", { style: "display:grid;gap:2px;padding:12px 14px;border:1px solid var(--line-strong);border-radius:12px;background:var(--raise)" },
          h("strong", { style: "font-size:17px" }, carName(v)), carSpec(v) ? h("span.muted", carSpec(v)) : null),
        h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, vehicleChips(v)));
    } catch { if (mine === lookupSeq) preview.hidden = true; }
  });
  const submit = h("button.btn.primary", { type: "submit" }, t("Create job"));
  form.append(h("div.sheet-actions", { style: "margin-top:0" }, submit));
  const close = sheet(t("New job"), form);
  form.addEventListener("submit", async e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const body = { title: data.title, description: data.description || undefined, reg: data.reg || undefined };
    submit.disabled = true;
    try {
      const { job } = await api("/api/jobs", { method: "POST", body });
      close();
      toast(t("Job {ref} created.", { ref: job.ref }));
      navigate(`#/jobs/${job.id}`);
    } catch (err) {
      showFieldErrors(form, err);
      toast(err.message, "bad");
    } finally { submit.disabled = false; }
  });
}

// ---------- detail ----------
async function renderDetail(view, id, { navigate, refreshCounts }) {
  const [d, { users }, ai] = await Promise.all([
    api(`/api/jobs/${encodeURIComponent(id)}`),
    api("/api/users").catch(() => ({ users: [] })),
    api("/api/ai/status").catch(() => ({ available: false })),
  ]);
  const base = `/api/jobs/${encodeURIComponent(id)}`;
  const reload = () => { refreshCounts?.(); return renderDetail(view, id, { navigate, refreshCounts }); };

  const statusBox = h("div.stack");
  const notesBox = h("div.stack");
  const photosBox = h("div.stack");
  const aiBox = h("div.stack");
  const moneyBox = h("div.stack");
  const partsBox = h("div.stack");
  const timerBox = h("div.stack");
  const toolsBox = h("div.stack");

  async function patch(body, okText) {
    const { job } = await api(base, { method: "PATCH", body });
    d.job = { ...d.job, ...job };
    if (okText) toast(okText);
    return job;
  }

  // ---- header ----
  const v = d.vehicle;
  const head = h("div.stack", { style: "gap:12px;margin-bottom:22px" },
    h("div", { style: "display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap" },
      h("a.btn.small.ghost", { href: "#/jobs", style: "padding-left:4px" }, icon("back"), t("Jobs")),
      h("button.btn.small", { type: "button", onclick: () => editJobSheet(d, users, reload) }, t("Edit job"))),
    v?.reg ? h("div", h("span.plate", { style: "font-size:24px;padding:6px 14px;border-radius:7px" }, formatReg(v.reg))) : null,
    v ? h("p", { style: "margin:0;font-size:17px;font-weight:600" }, carLine(v, true) || t("Car details not looked up yet")) : null,
    h("p.kicker", `${d.job.ref}${d.booking ? ` · ${t("booking {ref}", { ref: d.booking.ref })}` : ""}`),
    h("h1.h1.chrome", jobTitle(d.job.title)),
  );

  // ---- customer + issue ----
  const c = d.customer;
  const customerCard = c ? h("section.card.stack",
    h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap" },
      h("div", { style: "display:grid;gap:2px" }, h("span.muted.small", t("Customer")), h("strong", c.name)),
      c.phone ? h("a.btn.primary", { href: `tel:${c.phone}` }, icon("phone"), fmtPhone(c.phone)) : h("span.muted.small", t("No phone number")),
    ),
  ) : null;
  // ---- calendar: day booked in, quick status flags ----
  const sched = scheduleFields(d.job);
  const scheduleCard = h("section.card.stack",
    h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap" }, sectionTitle(t("Booked in"), "calendar"),
      d.job.scheduled_date ? h("a.btn.small.ghost", { href: `#/calendar/${d.job.scheduled_date}` }, t("Show in calendar")) : null),
    h("p", { style: "margin:0;font-weight:600" }, d.job.scheduled_date ? [dayLong(d.job.scheduled_date), d.job.scheduled_time].filter(Boolean).join(", ") : t("Not on the calendar yet.")),
    sched.el,
    h("div", h("button.btn", { type: "button", onclick: async e => {
      const btn = e.currentTarget; btn.disabled = true;
      try {
        const v = sched.value();
        await patch(v, v.scheduled_date ? t("Booked in for {day}.", { day: dayLong(v.scheduled_date) }) : t("Taken off the calendar."));
        await reload();
      } catch (err) { toast(err.message, "bad"); btn.disabled = false; }
    } }, t("Save day"))),
    h("div.stack", { style: "gap:8px" }, h("span.muted.small", t("Quick updates")), flagToggles(d.job, () => reload())),
  );
  const vehicleCard = h("section.card.stack", h("h2.h2", t("Vehicle")),
    v ? vehiclePanel(v, { onChange: reload }) : h("p.muted", { style: "margin:0" }, t("No registration on this job yet. Add one with Edit job.")));
  const issueCard = h("section.card.stack",
    h("h2.h2", t("Issue")),
    // "Translate" covers the job's title too (typed by whoever made the job, in their language).
    d.job.description
      ? translatable(d.job.description, undefined, `${jobTitle(d.job.title)}\n\n${d.job.description}`)
      : [h("p.muted", { style: "margin:0" }, t("No description given.")), translatable(jobTitle(d.job.title), "margin:0;font-weight:600")],
  );

  // ---- status ----
  function drawStatus() {
    const s = d.job.status;
    const buttons = NEXT[s].map(to => {
      const cls = to === "cancelled" ? "btn danger" : to === "completed" || (to === "in_progress" && s === "open") ? "btn primary" : "btn";
      return h("button", { type: "button", class: cls, style: "flex:1 1 150px;min-height:56px;font-size:12px", onclick: async e => {
        if (to === "cancelled" && !confirm(t("Cancel this job?"))) return;
        e.currentTarget.disabled = true;
        try { await patch({ status: to }, MOVED[to]); drawStatus(); refreshCounts?.(); }
        catch (err) { toast(err.message, "bad"); drawStatus(); }
      } }, ACTION_LABELS[to](s));
    });
    const times = [
      d.job.started_at ? t("Started {when}", { when: fmtAgo(d.job.started_at) }) : null,
      d.job.completed_at ? t("completed {when}", { when: fmtAgo(d.job.completed_at) }) : null,
    ].filter(Boolean).join(", ");
    statusBox.replaceChildren(
      h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap" }, h("h2.h2", t("Status")), statusChip(s)),
      buttons.length ? h("div", { style: "display:flex;flex-wrap:wrap;gap:10px" }, buttons) : h("p.muted.small", { style: "margin:0" }, t("This job is closed.")),
      times ? h("p.muted.small", { style: "margin:0" }, times) : null,
    );
  }

  // ---- assignee ----
  const assignee = h("select.input", { name: "assigned_to", onchange: async () => {
    try { await patch({ assigned_to: assignee.value || null }, assignee.value ? t("Assigned to {name}.", { name: assignee.selectedOptions[0].textContent }) : t("Unassigned.")); }
    catch (err) { toast(err.message, "bad"); assignee.value = d.job.assigned_to || ""; }
  } },
  h("option", { value: "" }, t("Nobody yet")),
  users.map(u => h("option", { value: u.id, selected: u.id === d.job.assigned_to }, u.name)));

  // ---- car details: mileage + VIN ----
  const mileage = h("input.input", { name: "mileage", inputmode: "numeric", pattern: "[0-9]*", maxlength: 6, autocomplete: "off", value: d.job.mileage ?? "", placeholder: v?.last_mileage ? t("Last known {miles}", { miles: v.last_mileage }) : t("Miles on the clock") });
  const vinInput = h("input.input.mono", { name: "vin", maxlength: 17, autocapitalize: "characters", autocomplete: "off", spellcheck: "false", value: v?.vin || "", placeholder: t("17 characters"), style: "text-transform:uppercase;letter-spacing:.08em" });
  vinInput.addEventListener("input", () => {
    const pos = vinInput.selectionStart;
    vinInput.value = vinInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    try { vinInput.setSelectionRange(pos, pos); } catch {}
  });
  const carForm = h("form.form",
    h("div.form-row",
      field(t("Mileage"), mileage),
      v ? field("VIN", vinInput, t("From the scan tool or the windscreen plate.")) : null,
    ),
    h("div", h("button.btn", { type: "submit" }, t("Save car details"))),
  );
  carForm.addEventListener("submit", async e => {
    e.preventDefault();
    showFieldErrors(carForm, null);
    const body = {};
    const m = mileage.value.trim();
    if (m) {
      if (!/^\d{1,6}$/.test(m)) return showFieldErrors(carForm, { fields: { mileage: t("Whole miles, up to 999999.") } });
      body.mileage = Number(m);
    }
    const vn = vinInput.value.trim();
    if (v && vn && vn !== (v.vin || "")) {
      if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vn)) return showFieldErrors(carForm, { fields: { vin: t("A VIN is 17 letters and numbers (no I, O or Q).") } });
      body.vin = vn;
    }
    if (!Object.keys(body).length) return toast(t("Nothing to save."));
    try {
      const res = await api(`${base}/vehicle`, { method: "PATCH", body });
      d.job = { ...d.job, ...res.job };
      if (res.vehicle) d.vehicle = { ...d.vehicle, ...res.vehicle };
      toast(t("Car details saved."));
    } catch (err) { showFieldErrors(carForm, err); toast(err.message, "bad"); }
  });

  // ---- notes ----
  function drawNotes() {
    const input = h("textarea.input", { name: "body", rows: 3, maxlength: 4000, placeholder: t("What you found, codes, parts ordered…") });
    const add = h("button.btn.primary", { type: "submit" }, t("Add note"));
    const form = h("form.form", { style: "gap:10px" }, field(t("Add a note"), input), h("div", add));
    form.addEventListener("submit", async e => {
      e.preventDefault();
      if (!input.value.trim()) return input.focus();
      add.disabled = true;
      try {
        const { note } = await api(`${base}/notes`, { method: "POST", body: { body: input.value } });
        d.notes = [...d.notes, note];
        drawNotes();
      } catch (err) { showFieldErrors(form, err); toast(err.message, "bad"); add.disabled = false; }
    });
    notesBox.replaceChildren(
      sectionTitle(t("Notes")),
      d.notes.length
        ? h("div.list", d.notes.map(n => h("div.row",
          h("span.title", n.author_name || t("Someone")),
          h("span.muted.small", n.edited_at ? `${fmtAgo(n.created_at)} · ${t("edited")}` : fmtAgo(n.created_at)),
          h("div", { style: "grid-column:1/-1" }, scheduleNoteText(n.body) ? h("p", { style: "margin:0;font-weight:600;color:var(--led)" }, scheduleNoteText(n.body)) : translatable(n.body)),
          n.mine ? h("div", { style: "grid-column:1/-1;display:flex;gap:8px;flex-wrap:wrap" },
            h("button.btn.small.ghost", { type: "button", onclick: () => editNote(n) }, t("Edit")),
            h("button.btn.small.ghost", { type: "button", style: "color:var(--bad)", onclick: async () => {
              if (!confirm(t("Delete this note?"))) return;
              try {
                await api(`${base}/notes/${encodeURIComponent(n.id)}`, { method: "DELETE" });
                d.notes = d.notes.filter(x => x.id !== n.id);
                drawNotes(); toast(t("Note deleted."));
              } catch (err) { toast(err.message, "bad"); }
            } }, t("Delete"))) : null)))
        : h("p.muted.small", { style: "margin:0" }, t("No notes yet.")),
      form,
    );
  }

  function editNote(n) {
    const input = h("textarea.input", { name: "body", rows: 5, maxlength: 4000 }, n.body);
    const form = h("form.form", { id: "edit-note", novalidate: true }, field(t("Note"), input));
    const save = h("button.btn.primary", { type: "submit", form: "edit-note" }, t("Save"));
    const close = sheet(t("Edit note"), form, [save]);
    form.addEventListener("submit", async e => {
      e.preventDefault();
      if (!input.value.trim()) return input.focus();
      save.disabled = true;
      try {
        const { note } = await api(`${base}/notes/${encodeURIComponent(n.id)}`, { method: "PATCH", body: { body: input.value } });
        d.notes = d.notes.map(x => (x.id === n.id ? { ...x, ...note, mine: true, author_name: x.author_name } : x));
        close(); drawNotes(); toast(t("Note updated."));
      } catch (err) { showFieldErrors(form, err); toast(err.message, "bad"); save.disabled = false; }
    });
  }

  // ---- photos and videos ----
  let uploading = null; // { done, total, progress } while files go up
  async function addFiles(files) {
    if (!files.length) return;
    uploading = { done: 0, total: files.length, progress: 0 };
    drawPhotos();
    let added = 0;
    for (const f of files) {
      try {
        const file = isVideo(f)
          ? await uploadVideo(base, f, p => { uploading.progress = p; drawProgress(); })
          : await uploadPhoto(api, base, f);
        d.files = [...d.files, file];
        added++;
      } catch (err) { toast(err.message, "bad"); }
      uploading.done++; uploading.progress = 0;
      drawPhotos();
    }
    uploading = null;
    drawPhotos();
    if (added) toast(tn(added, "{n} file added.|{n} files added."));
  }
  const progressBar = h("div", { style: "height:6px;border-radius:99px;background:var(--line);overflow:hidden" }, h("div", { style: "height:100%;width:0;background:var(--led);transition:width .2s" }));
  function drawProgress() {
    if (!uploading) return;
    const share = (uploading.done + uploading.progress) / uploading.total;
    progressBar.firstChild.style.width = `${Math.round(share * 100)}%`;
  }
  function picker(attrs, label, iconName, primary) {
    const input = h("input.sr", { type: "file", ...attrs });
    input.addEventListener("change", () => { const files = [...input.files]; input.value = ""; addFiles(files); });
    return h(`label.btn${primary ? ".primary" : ""}`, { style: "cursor:pointer;flex:1 1 120px" }, icon(iconName), label, input);
  }
  function drawPhotos() {
    const buttons = h("div", { style: "display:flex;flex-wrap:wrap;gap:8px" },
      picker({ accept: "image/*", capture: "environment", multiple: true }, t("Take photo"), "camera", true),
      picker({ accept: "video/*", capture: "environment" }, t("Record video"), "video"),
      picker({ accept: "image/*,video/*", multiple: true }, t("From gallery"), "image"));
    const tile = f => h("button", { type: "button", "aria-label": f.kind === "video" ? t("Play video") : t("Open photo"), style: "position:relative;padding:0;border:1px solid var(--line);border-radius:10px;overflow:hidden;background:var(--raise);cursor:pointer;aspect-ratio:1", onclick: () => viewPhoto(f) },
      f.kind === "video"
        ? [h("video", { src: `${f.url}#t=0.5`, muted: true, playsInline: true, preload: "metadata", style: "display:block;width:100%;height:100%;object-fit:cover;pointer-events:none" }),
           h("span", { style: "position:absolute;inset:auto 6px 6px auto;display:grid;place-items:center;width:28px;height:28px;border-radius:99px;background:rgba(0,0,0,.65)" }, icon("play"))]
        : h("img", { src: f.thumb_url || f.url, alt: f.caption || t("Job photo"), loading: "lazy", style: "display:block;width:100%;height:100%;object-fit:cover" }));
    const grid = d.files.length
      ? h("div", { style: "display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px" }, d.files.map(tile))
      : h("p.muted.small", { style: "margin:0" }, t("No photos yet. Snap the dash, the codes, the part numbers."));
    photosBox.replaceChildren(
      h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap" }, sectionTitle(t("Photos and videos"), "camera"),
        d.files.length ? h("button.btn.small", { type: "button", onclick: () => openSend("report") }, icon("send"), t("Send to customer")) : null),
      uploading ? h("div.stack", { style: "gap:6px" }, h("span.muted.small", t("Uploading {done} of {total}…", { done: Math.min(uploading.done + 1, uploading.total), total: uploading.total })), progressBar) : buttons,
      grid,
    );
    drawProgress();
  }

  function viewPhoto(f) {
    const del = h("button.btn.danger", { type: "button", onclick: async () => {
      if (!confirm(f.kind === "video" ? t("Delete this video?") : t("Delete this photo?"))) return;
      try {
        await api(`${base}/files/${encodeURIComponent(f.id)}`, { method: "DELETE" });
        d.files = d.files.filter(x => x.id !== f.id);
        close(); drawPhotos(); toast(f.kind === "video" ? t("Video deleted.") : t("Photo deleted."));
      } catch (err) { toast(err.message, "bad"); }
    } }, t("Delete"));
    const open = h("a.btn", { href: f.url, target: "_blank", rel: "noopener" }, f.kind === "video" ? t("Open video") : t("Open full size"));
    const media = f.kind === "video"
      ? h("video", { src: f.url, controls: true, playsInline: true, preload: "metadata", style: "display:block;width:100%;max-height:70dvh;border-radius:10px;background:#000" })
      : h("img", { src: f.url, alt: f.caption || t("Job photo"), style: "display:block;width:100%;max-height:70dvh;object-fit:contain;border-radius:10px;background:#000" });
    const close = sheet(f.caption || (f.kind === "video" ? t("Video") : t("Photo")),
      h("div.stack", media,
        h("p.muted.small", { style: "margin:0" }, [t("Added {when}", { when: fmtAgo(f.created_at) }), fmtSize(f.size)].join(" · "))),
      [del, open]);
  }

  // ---- invoices, quotes and emails to the customer ----
  let docs = [], emails = [];
  async function loadMoney() {
    try {
      const [inv, quo, mail] = await Promise.all([
        api(`/api/documents?kind=invoice&job_id=${encodeURIComponent(id)}`),
        api(`/api/documents?kind=quote&job_id=${encodeURIComponent(id)}`),
        api(`/api/mail?job_id=${encodeURIComponent(id)}`),
      ]);
      docs = [...quo.documents, ...inv.documents];
      emails = mail.emails;
    } catch (err) { toast(err.message, "bad"); }
    drawMoney();
  }
  function drawMoney() {
    const rows = docs.map(doc => h("a.row", { href: `#/invoices/${encodeURIComponent(doc.id)}` },
      h("span.title", `${doc.number} · ${fmtMoney(doc.total_pence)}`),
      docChip(doc),
      h("span.sub", [doc.kind === "invoice" ? t("Invoice") : t("Quote"), fmtDay(doc.issue_date), doc.kind === "invoice" && doc.balance_pence > 0 && doc.status !== "draft" ? t("{amount} to pay", { amount: fmtMoney(doc.balance_pence) }) : null].filter(Boolean).join(" · "))));
    const sent = emails.slice(0, 5).map(e => h("div.row",
      h("span.title", e.subject),
      chip(e.status === "sent" ? "sent" : "failed"),
      h("span.sub", [e.to_email, fmtAgo(e.created_at), e.sent_by_name, e.attachments.length ? tn(e.attachments.length, "{n} attachment|{n} attachments") : null].filter(Boolean).join(" · "))));
    moneyBox.replaceChildren(
      h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap" }, sectionTitle(t("Invoices and quotes"), "invoice"),
        h("button.btn.small", { type: "button", onclick: () => openSend(docs.some(x => x.kind === "invoice" && x.status !== "void") ? "invoice" : "report") }, icon("send"), t("Email customer"))),
      rows.length ? h("div.list", rows) : h("p.muted.small", { style: "margin:0" }, t("No invoice or quote for this job yet.")),
      h("div", { style: "display:flex;flex-wrap:wrap;gap:8px" },
        h("a.btn.primary", { href: `#/invoices/new/invoice/${encodeURIComponent(id)}`, style: "flex:1 1 140px" }, icon("plus"), t("New invoice")),
        h("a.btn", { href: `#/invoices/new/quote/${encodeURIComponent(id)}`, style: "flex:1 1 140px" }, icon("plus"), t("New quote"))),
      sent.length ? [h("h3", { style: "margin:6px 0 0;font:600 13px/1.3 var(--body);color:var(--mist)" }, t("Emails sent")), h("div.list", sent)] : null,
    );
  }
  // ---- time on the job: start / pause per person, one running timer each ----
  let ws = null, tick = null;
  const dur = sec => { const m = Math.floor(sec / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
  async function loadWorkshop() {
    try { ws = await api(`${base}/workshop`); } catch (err) { timerBox.replaceChildren(h("p.hint", err.message)); return; }
    drawTimer(); drawTools();
  }
  function drawTimer() {
    clearInterval(tick);
    const mineRunning = ws.running_mine;
    const live = h("strong", { style: "font:600 28px/1 var(--mono);letter-spacing:.04em" });
    // The clock shows your whole time on this job (earlier stretches + the one running), so it carries on after a pause.
    const base0 = ws.my_seconds || 0;
    const t0 = Date.now();
    const show = () => { const sec = base0 + (mineRunning ? Math.round((Date.now() - t0) / 1000) : 0); live.textContent = `${String(Math.floor(sec / 3600)).padStart(2, "0")}:${String(Math.floor(sec / 60) % 60).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`; };
    show();
    if (mineRunning) tick = setInterval(show, 1000);
    const btn = h("button.btn", { type: "button", class: mineRunning ? "" : "primary", style: "min-height:56px;flex:1 1 160px;font-size:13px", onclick: async () => {
      btn.disabled = true;
      try {
        const res = await api(`${base}/timer/${mineRunning ? "pause" : "start"}`, { method: "POST" });
        ws = res; drawTimer();
        toast(mineRunning ? t("Timer paused.") : res.paused_job_id ? t("Timer started. Your other job was paused.") : t("Timer started."));
      } catch (err) { toast(err.message, "bad"); btn.disabled = false; }
    } }, mineRunning ? t("⏸ Pause") : t("▶ Start working"));
    timerBox.replaceChildren(
      h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap" }, sectionTitle(t("Time on this job"), "today"),
        h("button.btn.small.ghost", { type: "button", onclick: addTimeSheet }, icon("plus"), t("Add time"))),
      h("div", { style: "display:flex;align-items:center;gap:14px;flex-wrap:wrap" }, mineRunning || base0 ? h("div", { style: "display:grid;gap:2px" }, h("span.muted.small", t("Your time")), live) : null, btn),
      ws.running_others.map(o => h("p.muted.small", { style: "margin:0" }, t("{name} is working on this now.", { name: o.user_name.split(" ")[0] }))),
      h("p", { style: "margin:0;font-size:14px" }, h("strong", t("Total {time}", { time: dur(ws.total_seconds) })),
        ws.by_user.length > 1 ? ` · ${ws.by_user.map(b => `${b.name.split(" ")[0]} ${dur(b.seconds)}`).join(" · ")}` : ""),
      ws.entries.length ? h("details", h("summary.muted.small", { style: "cursor:pointer" }, tn(ws.entries.length, "{n} time entry|{n} time entries")),
        h("div.list", { style: "margin-top:8px" }, ws.entries.map(e => h("div.row",
          h("span.title", `${e.user_name.split(" ")[0]} · ${dur(e.seconds)}${e.ended_at ? "" : ` · ${t("running")}`}${e.manual ? ` · ${t("added by hand")}` : ""}`),
          h("button.btn.small.ghost", { type: "button", "aria-label": t("Delete"), onclick: async () => {
            if (!confirm(t("Delete this time entry?"))) return;
            try { ws = await api(`${base}/time/${encodeURIComponent(e.id)}`, { method: "DELETE" }); drawTimer(); } catch (err) { toast(err.message, "bad"); }
          } }, "×"),
          h("span.sub", `${fmtDay(e.started_at.slice(0, 10))} ${new Date(e.started_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}${e.ended_at ? `–${new Date(e.ended_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}`))))) : null);
  }
  function addTimeSheet() {
    const who = h("select.input", {}, users.map(u => h("option", { value: u.id }, u.name)));
    const hours = h("input.input", { inputmode: "decimal", placeholder: "1.5" });
    const day = h("input.input", { type: "date", value: new Date().toISOString().slice(0, 10) });
    const form = h("form.form", { id: "add-time", novalidate: true }, field(t("Who"), who), h("div.form-row", field(t("Hours"), hours), field(t("Day"), day)));
    const save = h("button.btn.primary", { type: "submit", form: "add-time" }, t("Add time"));
    const close = sheet(t("Add time"), form, [save]);
    form.addEventListener("submit", async e => {
      e.preventDefault();
      const mins = Math.round((Number(hours.value.replace(",", ".")) || 0) * 60);
      if (mins < 1) return showFieldErrors(form, { fields: { minutes: t("Check this number.") } });
      try { ws = await api(`${base}/time`, { method: "POST", body: { minutes: mins, user_id: who.value, day: day.value } }); close(); drawTimer(); toast(t("Time added.")); }
      catch (err) { toast(err.message, "bad"); }
    });
  }
  // ---- job type and diagnostic tools used (each tool's fee goes onto the labour) ----
  const CATEGORIES = [["service", t("Service")], ["mechanical", t("Mechanical")], ["remap", t("Remap")], ["electrical", t("Electrical")], ["keys_coding", t("Keys & coding")], ["diagnostics", t("Diagnostics")], ["other", t("Other")]];
  let allTools = null;
  async function drawTools() {
    if (!allTools) allTools = (await api("/api/equipment").catch(() => ({ equipment: [] }))).equipment.filter(e => e.active);
    const used = new Set(ws.equipment.map(e => e.equipment_id));
    const cat = h("div.flag-toggles", CATEGORIES.map(([v, label]) => h("button", { type: "button", "aria-pressed": String(d.job.category === v), onclick: async () => {
      const next = d.job.category === v ? null : v;
      try { await patch({ category: next }); d.job.category = next; drawTools(); } catch (err) { toast(err.message, "bad"); }
    } }, label)));
    const tools = h("div.flag-toggles", allTools.map(e => h("button", { type: "button", "aria-pressed": String(used.has(e.id)), onclick: async () => {
      try {
        ws = used.has(e.id)
          ? await api(`${base}/equipment/${encodeURIComponent(e.id)}`, { method: "DELETE" })
          : await api(`${base}/equipment`, { method: "POST", body: { equipment_id: e.id } });
        drawTools();
      } catch (err) { toast(err.message, "bad"); }
    } }, e.fee_pence ? `${e.name} · ${fmtMoney(e.fee_pence)}` : e.name)));
    toolsBox.replaceChildren(
      h("h2.h2", t("Job type")), cat,
      h("h3", { style: "margin:8px 0 0;font:600 13px/1.3 var(--body);color:var(--mist)" }, t("Diagnostic tools used")), tools,
      h("p.muted.small", { style: "margin:0" }, ws.equipment_fee_pence
        ? t("{amount} goes onto the labour when you make the invoice. Tool prices are in Settings.", { amount: fmtMoney(ws.equipment_fee_pence) })
        : t("Tap the tools you used. Tool prices are in Settings.")));
  }

  // ---- parts used on the job (from approved supplier invoices, or added by hand) ----
  async function loadParts() {
    try {
      const p = await api(`${base}/parts`);
      const rows = p.parts.map(x => h("div.row",
        h("span.title", x.description),
        h("button.btn.small.ghost", { type: "button", "aria-label": t("Remove part"), onclick: async () => {
          if (!confirm(t("Remove {part} from this job?", { part: x.description }))) return;
          try { await api(`${base}/parts/${encodeURIComponent(x.id)}`, { method: "DELETE" }); loadParts(); } catch (err) { toast(err.message, "bad"); }
        } }, "×"),
        h("span.sub", [x.qty !== 1 ? `${x.qty} ×` : null, `${t("cost")} ${fmtMoney(x.cost_pence * x.qty)}`, `${t("price")} ${fmtMoney(Math.round(x.price_pence * x.qty))}`, x.supplier_ref].filter(Boolean).join(" · "))));
      partsBox.replaceChildren(
        h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap" }, sectionTitle(t("Parts"), "box"),
          h("button.btn.small", { type: "button", onclick: addPartSheet }, icon("plus"), t("Add part"))),
        p.invoices.map(inv => supplierInvoiceCard(inv)),
        rows.length ? h("div.list", rows) : h("p.muted.small", { style: "margin:0" }, t("No parts yet. Supplier invoices sent to parts@ land here once approved.")),
        rows.length ? h("p", { style: "margin:0;display:flex;gap:14px;flex-wrap:wrap;font-size:14px" },
          h("span.muted", `${t("Cost")} ${fmtMoney(p.totals.cost_pence)}`),
          h("strong", `${t("Price")} ${fmtMoney(p.totals.price_pence)}`),
          h("span", { style: "color:var(--good)" }, `${t("Profit")} ${fmtMoney(p.totals.profit_pence)}`)) : null);
    } catch (err) { partsBox.replaceChildren(h("p.hint", err.message)); }
  }
  /** One supplier invoice on the job: its lines, the PDF, and (if not added yet) one tap to add it. */
  function supplierInvoiceCard(inv) {
    const waiting = inv.status !== "approved";
    const lines = inv.lines.filter(l => !l.backordered && l.cost_total_pence !== 0);
    const add = h("button.btn.primary.small", { type: "button", onclick: async () => {
      add.disabled = true;
      try {
        const { added } = await api(`/api/parts/${encodeURIComponent(inv.id)}/approve`, { method: "POST", body: { job_id: id } });
        toast(tn(added, "{n} part added to the job.|{n} parts added to the job."));
        refreshCounts?.(); loadParts();
      } catch (err) { toast(err.message, "bad"); add.disabled = false; }
    } }, icon("plus"), t("Add to job"));
    return h("div", { style: `display:grid;gap:8px;padding:12px 14px;border-radius:12px;border:1px solid ${waiting ? "color-mix(in srgb, var(--led) 50%, var(--line))" : "var(--line)"};background:${waiting ? "rgba(191,227,255,.05)" : "transparent"}` },
      h("div", { style: "display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap" },
        h("strong", [inv.supplier, inv.supplier_ref].filter(Boolean).join(" · ") || t("Supplier invoice")),
        chip(waiting ? "queued" : "sent", waiting ? t("To approve") : t("Added"))),
      h("span.muted.small", [inv.doc_date ? fmtDay(inv.doc_date) : null, inv.total_pence != null ? `${t("Invoice total (incl. VAT): {total}", { total: fmtMoney(inv.total_pence) })}` : null].filter(Boolean).join(" · ")),
      waiting ? h("ul", { style: "margin:0;padding-left:18px;display:grid;gap:2px;font-size:14px" },
        lines.map(l => h("li", `${l.customer_description}${l.qty !== 1 ? ` ×${l.qty}` : ""} · ${fmtMoney(l.cost_total_pence)} → ${fmtMoney(Math.round(l.cost_total_pence * 1.12))}`))) : null,
      inv.error ? h("p.hint", { style: "margin:0" }, inv.error) : null,
      h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" },
        inv.pdf_url ? h("a.btn.small", { href: inv.pdf_url, target: "_blank", rel: "noopener" }, icon("invoice"), t("Open PDF")) : null,
        waiting ? add : null,
        waiting ? h("a.btn.small.ghost", { href: `#/parts/${encodeURIComponent(inv.id)}` }, t("Edit lines or markup")) : null));
  }
  function addPartSheet() {
    const desc = h("input.input", { name: "description", maxlength: 200, placeholder: t("e.g. Engine oil 5W-30 (5 L)") });
    const qty = h("input.input", { name: "qty", inputmode: "decimal", value: "1" });
    const cost = h("input.input", { name: "cost_pence", inputmode: "decimal", placeholder: "0.00" });
    const mk = h("input.input", { name: "markup_pct", inputmode: "decimal", value: "12" });
    const form = h("form.form", { id: "add-part", novalidate: true },
      field(t("Part"), desc), h("div.form-row", field(t("Qty"), qty), field(t("Our cost each, incl. VAT £"), cost), field(t("Markup %"), mk)));
    const save = h("button.btn.primary", { type: "submit", form: "add-part" }, t("Add part"));
    const close = sheet(t("Add part"), form, [save]);
    form.addEventListener("submit", async e => {
      e.preventDefault();
      const c = toPence(cost.value);
      if (!desc.value.trim()) return showFieldErrors(form, { fields: { description: t("Required.") } });
      if (c === null) return showFieldErrors(form, { fields: { cost_pence: t("Check this amount.") } });
      save.disabled = true;
      try {
        await api(`${base}/parts`, { method: "POST", body: { description: desc.value.trim(), qty: Number(qty.value.replace(",", ".")) || 1, cost_pence: c, markup_pct: Number(mk.value.replace(",", ".")) || 0 } });
        close(); toast(t("Part added.")); loadParts();
      } catch (err) { showFieldErrors(form, err); toast(err.message, "bad"); save.disabled = false; }
    });
  }

  function openSend(purpose) {
    sendSheet({ purpose, job: d, docs, onSent: loadMoney });
  }

  // ---- Ask AI ----
  function drawAi() {
    const ask = h("button.btn.primary", { type: "button", style: "min-height:52px", onclick: async () => {
      ask.disabled = true;
      ask.replaceChildren(h("span.spinner"), t("Thinking…"));
      try {
        const { suggestion } = await api(`/api/ai/jobs/${encodeURIComponent(id)}/suggest`, { method: "POST" });
        d.suggestion = suggestion;
      } catch (err) { toast(err.message, "bad"); }
      drawAi();
    } }, icon("spark"), d.suggestion ? t("Ask again") : t("Ask AI"));
    aiBox.replaceChildren(
      h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap" }, sectionTitle(t("Tool suggestions"), "spark"), ask),
      h("p.muted.small", { style: "margin:0" },
        t("Suggestions are a starting point, not a diagnosis. Check the car and back up the data before acting."),
        ai.available ? null : ` ${t("AI isn't connected yet, so these come from the workshop's own rules.")}`),
      d.suggestion ? suggestionView(d.suggestion) : null,
    );
  }

  function suggestionView(s) {
    const tone = { high: "good", medium: "warn", low: "bad" }[s.confidence] || "";
    const fb = (value, text) => h("button.btn.small", { type: "button", "aria-pressed": String(s.feedback === value), class: s.feedback === value ? "primary" : "", onclick: async () => {
      try {
        const { suggestion } = await api(`/api/ai/suggestions/${encodeURIComponent(s.id)}/feedback`, { method: "POST", body: { feedback: value } });
        d.suggestion = { ...d.suggestion, feedback: suggestion.feedback };
        drawAi();
        toast(t("Thanks, noted."));
      } catch (err) { toast(err.message, "bad"); }
    } }, text);
    const sub = text => h("h3", { style: "margin:4px 0 0;font:600 13px/1.3 var(--body);color:var(--mist)" }, text);
    return h("div.stack", { style: "gap:12px;border-top:1px solid var(--line);padding-top:14px" },
      h("div", { style: "display:flex;flex-wrap:wrap;gap:8px" },
        h("span.chip", { class: s.source === "ai" ? "info" : "dim" }, s.source === "ai" ? t("Suggested by AI") : t("Suggested by rules")),
        h("span.chip", { class: tone }, CONFIDENCE[s.confidence] || s.confidence),
        h("span.muted.small", { style: "align-self:center" }, fmtAgo(s.created_at))),
      h("p", { style: "margin:0" }, s.summary),
      s.likely_causes.length ? [sub(t("Likely causes")), h("ul", { style: listStyle }, s.likely_causes.map(x => h("li", x)))] : null,
      s.recommended_tools.length ? [sub(t("Tools to use")), h("div.list", s.recommended_tools.map(tool => h("div.row",
        h("span.title", t(tool.tool)),
        h("span", { style: "grid-column:1/-1" }, tool.function),
        h("span.sub", tool.why))))] : null,
      s.steps.length ? [sub(t("Steps")), h("ol", { style: listStyle }, s.steps.map(x => h("li", x)))] : null,
      s.cautions.length ? h("div", { role: "note", style: "display:grid;gap:8px;padding:12px 14px;border-radius:12px;border:1px solid color-mix(in srgb, var(--warn) 45%, var(--line));background:rgba(242,200,121,.06)" },
        h("strong", { style: "color:var(--warn);font-size:13px" }, t("Cautions")),
        h("ul", { style: listStyle }, s.cautions.map(x => h("li", x)))) : null,
      s.needs_more_info.length ? [sub(t("Would help to know")), h("ul", { style: listStyle }, s.needs_more_info.map(x => h("li", x)))] : null,
      h("div", { style: "display:flex;flex-wrap:wrap;align-items:center;gap:8px" }, h("span.muted.small", t("Was this useful?")), fb("helpful", t("Helpful")), fb("not_helpful", t("Not helpful"))),
    );
  }

  drawStatus(); drawNotes(); drawPhotos(); drawAi(); drawMoney(); loadMoney(); loadParts(); loadWorkshop();
  view.replaceChildren(
    head,
    h("div.grid-2", { style: "align-items:start" },
      h("div.stack",
        h("section.card.stack", timerBox),
        customerCard,
        vehicleCard,
        issueCard,
        h("section.card.stack", partsBox),
        h("section.card.stack", statusBox),
        h("section.card.stack", toolsBox),
        scheduleCard,
        h("section.card.stack", h("h2.h2", t("Job details")), field(t("Assigned to"), assignee), carForm),
        h("section.card.stack", moneyBox),
        h("section.card.stack",
          h("h2.h2", t("Delete job")),
          h("p.muted.small", { style: "margin:0" }, t("For a job added by mistake, or one that isn't a customer job (like our own car).")),
          h("button.btn.danger", { type: "button", onclick: () => deleteJobSheet(d.job, v, () => { refreshCounts?.(); navigate("#/jobs"); }) }, t("Delete job"))),
      ),
      h("div.stack",
        h("section.card.stack", aiBox),
        h("section.card.stack", photosBox),
        h("section.card.stack", notesBox),
      ),
    ),
  );
  document.title = `${v?.reg ? formatReg(v.reg) : d.job.ref} · ${t("Jobs")} · Curve Hub`;
  return () => clearInterval(tick); // stop the running clock when leaving the page
}

// ---------- delete job ----------
/** Asks before deleting a job; offers to keep its parts cost as an expense (e.g. parts for our own car). */
export async function deleteJobSheet(job, vehicle, done) {
  let parts = null;
  try { parts = await api(`/api/jobs/${job.id}/parts`); } catch {}
  const cost = parts?.totals?.cost_pence || 0;
  const keep = h("input", { type: "checkbox", checked: true });
  const name = [job.ref, vehicle?.reg ? formatReg(vehicle.reg) : null, jobTitle(job.title)].filter(Boolean).join(" · ");
  const content = h("div.stack", { style: "gap:12px" },
    h("p", { style: "margin:0" }, t("Delete {name}?", { name })),
    h("p.muted.small", { style: "margin:0" }, t("Its notes, photos, videos, parts, time and tools are deleted too. This can't be undone.")),
    cost ? h("label", { style: "display:flex;gap:10px;align-items:flex-start" }, keep,
      h("span", t("Keep what the parts cost ({amount}) as an expense", { amount: fmtMoney(cost) }), h("span.muted.small", { style: "display:block" }, t("Tick this for our own car: the parts were still paid for.")))) : null);
  const btn = h("button.btn.danger", { type: "button", onclick: async () => {
    btn.disabled = true;
    try {
      const r = await api(`/api/jobs/${job.id}`, { method: "DELETE", body: { parts_to_expense: !!cost && keep.checked } });
      close();
      toast(r.expense_id ? t("Job deleted. Parts kept as a {amount} expense.", { amount: fmtMoney(r.expense_pence) }) : t("Job deleted."));
      done?.();
    } catch (err) { toast(err.message, "bad"); btn.disabled = false; }
  } }, t("Delete job"));
  const close = sheet(t("Delete job"), content, [btn]);
}

// ---------- edit job ----------
function editJobSheet(d, users, reload) {
  const job = d.job, v = d.vehicle;
  const shownTitle = jobTitle(job.title); // in the reader's language; only saved when they actually change it
  const title = h("input.input", { name: "title", maxlength: 220, required: true, value: shownTitle });
  const reg = regField(v?.reg || "");
  const description = h("textarea.input", { name: "description", rows: 4, maxlength: 4000 }, job.description || "");
  const cust = customerBlock(d.customer);
  const assignee = h("select.input", { name: "assigned_to" },
    h("option", { value: "" }, t("Nobody yet")),
    users.map(u => h("option", { value: u.id, selected: u.id === job.assigned_to }, u.name)));
  const mileage = h("input.input", { name: "mileage", inputmode: "numeric", pattern: "[0-9]*", maxlength: 6, autocomplete: "off", value: job.mileage ?? "" });
  const vinInput = h("input.input.mono", { name: "vin", maxlength: 17, autocapitalize: "characters", autocomplete: "off", spellcheck: "false", value: v?.vin || "", style: "text-transform:uppercase;letter-spacing:.08em" });
  const form = h("form.form", { id: "edit-job", novalidate: true },
    field(t("What's the job?"), title),
    reg.el,
    field(t("Issue"), description),
    h("div.stack", { style: "gap:10px" }, h("h3", { style: "margin:6px 0 0;font:600 13px/1.3 var(--body);color:var(--mist)" }, t("Customer")), cust.el),
    field(t("Assigned to"), assignee),
    h("div.form-row", field(t("Mileage"), mileage), field("VIN", vinInput)),
  );
  const save = h("button.btn.primary", { type: "submit", form: "edit-job" }, t("Save"));
  const close = sheet(t("Edit job {ref}", { ref: job.ref }), form, [save]);

  form.addEventListener("submit", async e => {
    e.preventDefault();
    showFieldErrors(form, null);
    const body = {};
    if (!title.value.trim()) return showFieldErrors(form, { fields: { title: t("Required.") } });
    if (title.value.trim() !== shownTitle) body.title = title.value.trim();
    if (description.value.trim() !== (job.description || "")) body.description = description.value.trim();
    if (reg.changed()) {
      const r = reg.value();
      if (r && (r.length < 2 || r.length > 8)) return showFieldErrors(form, { fields: { reg: t("Enter a valid registration.") } });
      if (!r && !confirm(t("Remove the car from this job?"))) return;
      body.reg = r;
    }
    if ((assignee.value || null) !== (job.assigned_to || null)) body.assigned_to = assignee.value || null;
    const m = mileage.value.trim();
    if (m !== String(job.mileage ?? "")) {
      if (m && !/^\d{1,6}$/.test(m)) return showFieldErrors(form, { fields: { mileage: t("Whole miles, up to 999999.") } });
      body.mileage = m ? Number(m) : null;
    }
    const vn = vinInput.value.trim().toUpperCase();
    const vinChanged = vn !== (v?.vin || "");
    if (vinChanged && vn && !/^[A-HJ-NPR-Z0-9]{17}$/.test(vn)) return showFieldErrors(form, { fields: { vin: t("A VIN is 17 letters and numbers (no I, O or Q).") } });

    save.disabled = true;
    try {
      const c = await cust.resolve();
      if (c.customerId && c.customerId !== job.customer_id) body.customer_id = c.customerId;
      let outcome = null;
      if (Object.keys(body).length) outcome = (await api(`/api/jobs/${encodeURIComponent(job.id)}`, { method: "PATCH", body })).reg_change;
      await cust.saveDetails(c.customerId, c.patch);
      if (vinChanged && (v || (outcome && outcome !== "cleared"))) await api(`/api/jobs/${encodeURIComponent(job.id)}/vehicle`, { method: "PATCH", body: { vin: vn || null } });
      close();
      toast(outcome && REG_OUTCOME[outcome] ? REG_OUTCOME[outcome]() : t("Job updated."));
      await reload();
    } catch (err) {
      showFieldErrors(form, err);
      toast(err.message, "bad");
      save.disabled = false;
    }
  });
}
