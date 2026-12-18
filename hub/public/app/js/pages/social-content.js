// Social content studio: posts made from a job's photos and videos, with a version for each platform to copy,
// the media to save, and a tick for each platform once it's posted.
import { api, chip, empty, fmtAgo, h, icon, loading, sheet, t, toast } from "../core.js";
import { brandIcon } from "../brand-icons.js";

const PLATFORMS = [
  { key: "tiktok", name: "TikTok", open: "https://www.tiktok.com/upload" },
  { key: "instagram", name: "Instagram", open: "https://www.instagram.com/" },
  { key: "youtube", name: "YouTube Shorts", open: "https://studio.youtube.com/" },
  { key: "facebook", name: "Facebook", open: "https://www.facebook.com/" },
];

const widen = () => [...document.querySelectorAll(".sheet")].pop()?.classList.add("sheet-wide");
const flex = (...c) => h("div", { style: "display:flex;gap:8px;flex-wrap:wrap;align-items:center" }, c);

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = h("textarea", { style: "position:fixed;opacity:0" }, text);
    document.body.append(ta); ta.select(); document.execCommand("copy"); ta.remove();
  }
  toast(t("Copied. Paste it into the app."));
}

function thumb(f, size = 72) {
  const style = `display:block;width:${size}px;height:${size}px;object-fit:cover;border-radius:8px;border:1px solid var(--line);background:var(--raise)`;
  return f.kind === "video"
    ? h("span", { style: "position:relative;display:inline-block" },
      h("video", { src: `${f.url}#t=0.5`, muted: true, playsInline: true, preload: "metadata", style }),
      h("span", { style: "position:absolute;right:4px;bottom:4px;display:grid;place-items:center;width:22px;height:22px;border-radius:99px;background:rgba(0,0,0,.65)" }, icon("play")))
    : h("img", { src: f.thumb_url || f.url, alt: "", loading: "lazy", style });
}

const postedCount = c => PLATFORMS.filter(p => c.posted[p.key]).length;

/** The "Content" card on the Social page. */
export function contentSection() {
  const box = h("div.stack");
  const newBtn = h("button.btn.primary", { type: "button", onclick: () => pickJob(load) }, icon("plus"), t("New post from a job"));
  const card = h("section.card.stack",
    h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap" }, h("h2.h2", t("Content")), newBtn),
    h("p.muted.small", { style: "margin:0" }, t("Pick a job and its photos or videos. The Hub writes a TikTok, Instagram, YouTube Shorts and Facebook version. Copy each one, post it from the app, then tick it off here.")),
    box);

  async function load() {
    box.replaceChildren(loading());
    try {
      const { content } = await api("/api/social/content");
      if (!content.length) { box.replaceChildren(empty(t("No posts yet. Start with a job that has good photos or a short video."), "social")); return; }
      box.replaceChildren(h("div.list", content.map(c => h("button.row", { type: "button", style: "text-align:left;width:100%", onclick: () => openContent(c, load) },
        h("span.title", c.title),
        postedCount(c) === PLATFORMS.length ? chip("confirmed", t("All posted")) : chip(postedCount(c) ? "queued" : "draft", t("{n} of 4 posted", { n: postedCount(c) })),
        h("span.sub", [c.job_ref, fmtAgo(c.created_at)].filter(Boolean).join(" · ")),
        c.files.length ? h("div.sub", { style: "display:flex;gap:6px;flex-wrap:wrap" }, c.files.slice(0, 5).map(f => thumb(f, 48))) : null,
        h("div.sub", flex(...PLATFORMS.map(p => h("span", {
          title: `${p.name}: ${c.posted[p.key] ? t("Posted") : t("Not posted")}`,
          style: `position:relative;display:inline-flex;opacity:${c.posted[p.key] ? 1 : 0.35}`,
        }, brandIcon(p.key, 22), c.posted[p.key] ? h("span", { style: "position:absolute;right:-5px;bottom:-5px;display:grid;place-items:center;width:14px;height:14px;border-radius:99px;background:#3fb950;color:#000;font-size:10px;font-weight:700" }, "✓") : null)))),
      ))));
    } catch (err) { box.replaceChildren(empty(err.message, "social")); }
  }
  load();
  return card;
}

// ---------- step 1 and 2: job, then its media ----------
async function pickJob(reload) {
  const body = h("div.stack", loading());
  const close = sheet(t("New post from a job"), body);
  widen();
  try {
    const { jobs } = await api("/api/social/content-jobs");
    if (!jobs.length) { body.replaceChildren(empty(t("No jobs with photos or videos yet. Add some on a job first."), "camera")); return; }
    body.replaceChildren(
      h("p.muted.small", { style: "margin:0" }, t("Jobs with photos or videos, newest first.")),
      h("div.list", jobs.map(j => h("button.row", { type: "button", style: "text-align:left;width:100%", onclick: () => pickMedia(j, body, close, reload) },
        h("span.title", [j.ref, [j.make, j.model].filter(Boolean).join(" ")].filter(Boolean).join(" · ")),
        j.posts ? chip("confirmed", t("Has a post")) : null,
        h("span.sub", j.title),
        h("span.sub", t("{photos} photos · {videos} videos", { photos: j.files - (j.videos || 0), videos: j.videos || 0 })),
      ))),
    );
  } catch (err) { body.replaceChildren(empty(err.message, "social")); }
}

async function pickMedia(job, body, close, reload) {
  body.replaceChildren(loading());
  const { files } = await api(`/api/social/content-jobs/${encodeURIComponent(job.id)}/files`);
  const chosen = new Set(files.slice(0, 6).map(f => f.id));
  const grid = h("div", { style: "display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px" });
  const count = h("small.muted");
  const draw = () => {
    grid.replaceChildren(...files.map(f => {
      const on = chosen.has(f.id);
      return h("button", {
        type: "button", "aria-pressed": String(on), "aria-label": f.kind === "video" ? t("Video") : t("Photo"),
        style: `position:relative;padding:0;border:2px solid ${on ? "var(--led)" : "transparent"};border-radius:10px;overflow:hidden;background:var(--raise);aspect-ratio:1;cursor:pointer;opacity:${on ? 1 : 0.55}`,
        onclick: () => { on ? chosen.delete(f.id) : chosen.add(f.id); draw(); },
      },
      f.kind === "video"
        ? h("video", { src: `${f.url}#t=0.5`, muted: true, playsInline: true, preload: "metadata", style: "display:block;width:100%;height:100%;object-fit:cover;pointer-events:none" })
        : h("img", { src: f.thumb_url || f.url, alt: "", loading: "lazy", style: "display:block;width:100%;height:100%;object-fit:cover" }),
      h("span", { style: `position:absolute;top:6px;right:6px;display:grid;place-items:center;width:24px;height:24px;border-radius:99px;background:${on ? "var(--led)" : "rgba(0,0,0,.55)"};color:#000;font-weight:700` }, on ? "✓" : ""),
      f.kind === "video" ? h("span", { style: "position:absolute;left:6px;bottom:6px;display:grid;place-items:center;width:24px;height:24px;border-radius:99px;background:rgba(0,0,0,.65)" }, icon("play")) : null);
    }));
    count.textContent = t("{n} selected", { n: chosen.size });
    go.disabled = !chosen.size;
  };
  const angle = h("input.input", { type: "text", maxlength: 300, placeholder: t("e.g. before and after, all keys lost, the fault we found") });
  const go = h("button.btn.primary", { type: "button" }, icon("spark"), t("Write the posts"));
  const back = h("button.btn.ghost", { type: "button", onclick: () => { close(); pickJob(reload); } }, t("Back"));
  go.addEventListener("click", async () => {
    go.disabled = true; back.disabled = true;
    go.replaceChildren(h("span.spinner"), t("Writing… (about 20 seconds)"));
    try {
      const { content } = await api("/api/social/content", { method: "POST", body: { job_id: job.id, file_ids: [...chosen], angle: angle.value.trim() || undefined } });
      close(); reload(); openContent(content, reload);
    } catch (err) {
      toast(err.fields?.file_ids || err.message, "bad");
      go.disabled = false; back.disabled = false; go.replaceChildren(icon("spark"), t("Write the posts"));
    }
  });
  body.replaceChildren(
    h("p", { style: "margin:0" }, h("b", job.ref), ` · ${job.title}`),
    h("div", { style: "display:flex;justify-content:space-between;align-items:center;gap:8px" }, h("span", t("Tap to choose what goes in the post")), count),
    grid,
    h("label.field", h("span", t("Anything to highlight? (optional)")), angle),
    flex(back, go),
  );
  draw();
}

// ---------- the post: one block per platform ----------
function openContent(c, reload) {
  const body = h("div.stack");
  const close = sheet(c.title, body);
  widen();

  const save = async (patch, quiet) => {
    try {
      const { content } = await api(`/api/social/content/${c.id}`, { method: "PATCH", body: patch });
      Object.assign(c, content);
      if (!quiet) toast(t("Saved."));
      reload();
      return true;
    } catch (err) { toast(err.message, "bad"); return false; }
  };

  function editor(field, rows, max) {
    const ta = h(rows > 1 ? "textarea.input" : "input.input", { rows, maxlength: max, style: "font-size:15px;line-height:1.45" });
    ta.value = c[field] || "";
    ta.addEventListener("change", () => save({ [field]: ta.value }, true));
    return ta;
  }

  function block(p) {
    const posted = c.posted[p.key];
    const fields = p.key === "youtube"
      ? [h("label.field", h("span", t("Title")), editor("youtube_title", 1, 100)), h("label.field", h("span", t("Description")), editor("youtube", 5, 5000))]
      : [editor(p.key, p.key === "tiktok" ? 5 : 8, p.key === "facebook" ? 5000 : 2200)];
    const copyBtns = p.key === "youtube"
      ? [h("button.btn.small", { type: "button", onclick: () => copyText(c.youtube_title) }, t("Copy title")), h("button.btn.small", { type: "button", onclick: () => copyText(c.youtube) }, t("Copy description"))]
      : [h("button.btn.small.primary", { type: "button", onclick: () => copyText(c[p.key]) }, t("Copy"))];
    const toggle = h("button.btn.small" + (posted ? ".ghost" : ""), { type: "button", onclick: async () => { if (await save({ platform: p.key, posted: !posted }, true)) draw(); } },
      posted ? t("Undo posted") : t("Mark posted"));
    return h("section.card.stack", { style: "gap:10px;padding:14px" },
      h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap" },
        h("h3.h3", { style: "margin:0;display:flex;align-items:center;gap:10px" }, brandIcon(p.key, 26), p.name),
        posted ? chip("confirmed", t("Posted {when}", { when: fmtAgo(posted) })) : chip("draft", t("Not posted"))),
      ...fields,
      flex(...copyBtns, h("a.btn.small.ghost", { href: p.open, target: "_blank", rel: "noopener" }, brandIcon(p.key, 16), t("Open {app}", { app: p.name.split(" ")[0] })), toggle));
  }

  function draw() {
    const media = c.files.length
      ? h("div.stack", { style: "gap:8px" },
        h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, c.files.map(f => h("a", { href: f.url, download: f.filename || "", target: "_blank", rel: "noopener", title: t("Save") }, thumb(f, 84)))),
        h("small.muted", t("Tap a photo or video to open it, then save it to your phone and post it with the text below.")))
      : h("p.muted.small", { style: "margin:0" }, t("The photos for this post have been deleted from the job."));
    const tips = c.tips.length
      ? h("div.stack", { style: "gap:4px;padding:10px 12px;border-left:3px solid var(--led);background:var(--raise);border-radius:6px" },
        h("b", { style: "font-size:14px" }, t("Before you post")),
        ...c.tips.map(x => h("span", { style: "font-size:14px" }, (/^(check|sprawdź)/i.test(x) ? "⚠️ " : "🎬 ") + x)))
      : null;
    const rewriteAngle = h("input.input", { type: "text", maxlength: 300, placeholder: t("Change what it highlights (optional)") });
    rewriteAngle.value = c.angle || "";
    const rewrite = h("button.btn", { type: "button" }, icon("spark"), t("Write again"));
    rewrite.addEventListener("click", async () => {
      if (!confirm(t("Write all four posts again? Your edits will be replaced."))) return;
      rewrite.disabled = true; rewrite.replaceChildren(h("span.spinner"), t("Writing…"));
      try {
        const { content } = await api(`/api/social/content/${c.id}/regenerate`, { method: "POST", body: { angle: rewriteAngle.value.trim() || undefined } });
        Object.assign(c, content); reload(); draw(); toast(t("New versions written."));
      } catch (err) { toast(err.message, "bad"); rewrite.disabled = false; rewrite.replaceChildren(icon("spark"), t("Write again")); }
    });
    const del = h("button.btn.danger.small", { type: "button", onclick: async () => {
      if (!confirm(t("Delete this post from the Hub? Anything already on the platforms stays there."))) return;
      try { await api(`/api/social/content/${c.id}`, { method: "DELETE" }); close(); reload(); toast(t("Deleted.")); }
      catch (err) { toast(err.message, "bad"); }
    } }, t("Delete"));
    body.replaceChildren(
      c.job_ref ? h("a.muted.small", { href: `#/jobs/${c.job_id}` }, t("From job {ref}", { ref: c.job_ref })) : null,
      media,
      h("p.small", { style: "margin:0;color:var(--warn, #d29922)" }, t("Check no number plates, faces or paperwork can be read in the photos before posting.")),
      tips,
      ...PLATFORMS.map(block),
      c.ai ? null : h("p.muted.small", { style: "margin:0" }, t("Written from a template because the AI wasn't available. Try Write again later.")),
      h("div.stack", { style: "gap:8px" }, rewriteAngle, flex(rewrite, del)),
    );
  }
  draw();
}
