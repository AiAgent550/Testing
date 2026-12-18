// Social content studio: pick a job, tick its photos and videos, and Claude writes a ready-to-paste version for
// TikTok, Instagram, YouTube Shorts and Facebook (looking at up to 4 of the photos). Staff copy each one, post it
// from the platform's own app with the media saved from the Hub, and tick it off here. No platform login needed.
import { z } from "zod";
import type { Env } from "../../lib/env";
import type { Ctx, Router } from "../../lib/router";
import { userOf } from "../../lib/router";
import { audit } from "../../lib/audit";
import { toB64 } from "../../lib/crypto";
import { all, first, newId, now, run } from "../../lib/db";
import { HttpError, badRequest, json, notFound } from "../../lib/http";
import { guard, record } from "../../lib/ratelimit";
import { bool, oneOf, optional, parse, str } from "../../lib/validate";
import { aiAvailable, structured } from "../ai/client";
import { redactContacts } from "../ai/prompt";

export const PLATFORMS = ["tiktok", "instagram", "youtube", "facebook"] as const;
type ContentPlatform = typeof PLATFORMS[number];
const MAX_IMAGES = 4, MAX_IMAGE_BYTES = 3.5 * 1024 * 1024, MAX_FILES = 20;

interface ContentRow {
  id: string; job_id: string | null; title: string; angle: string | null; file_ids: string;
  tiktok: string; instagram: string; youtube_title: string; youtube: string; facebook: string; tips: string;
  tiktok_posted_at: string | null; instagram_posted_at: string | null; youtube_posted_at: string | null; facebook_posted_at: string | null;
  model: string | null; created_by: string | null; created_at: string; updated_at: string;
}
interface FileRow {
  id: string; job_id: string; r2_key: string; kind: "photo" | "video"; content_type: string; size: number;
  preview_key: string | null; filename: string | null; caption: string | null; created_at: string;
}

export const Draft = z.object({
  title: z.string(),
  tiktok: z.string(),
  instagram: z.string(),
  youtube_title: z.string(),
  youtube: z.string(),
  facebook: z.string(),
  tips: z.array(z.string()),
});
export type Draft = z.infer<typeof Draft>;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "tiktok", "instagram", "youtube_title", "youtube", "facebook", "tips"],
  properties: {
    title: { type: "string" },
    tiktok: { type: "string" },
    instagram: { type: "string" },
    youtube_title: { type: "string" },
    youtube: { type: "string" },
    facebook: { type: "string" },
    tips: { type: "array", items: { type: "string" } },
  },
};

export const SYSTEM = `You write social media posts for Curve Performance, an independent garage in Coalisland, Co. Tyrone, Northern Ireland.
Specialists in Mercedes-Benz, VW Group (VW, Audi, SEAT, Skoda, Cupra) and BMW/MINI: ECU remapping, key programming
(including all keys lost), dealer-level coding and retrofits, module repair and replacement, diagnostics, servicing and repairs.
Phone 07734 272203. Website curveperformance.co.uk.

You get a job from the workshop (title, issue, notes that may be in Polish, the car) and sometimes photos from it.
Write one post for each platform, in British English, about what came in, what was done and the result.

Voice: confident, straight-talking, local and friendly. Short sentences. Sound like the people doing the work, not an agency.
Never cheesy, never clickbait lies. A few emojis on TikTok and Instagram are fine; at most one or two on Facebook and YouTube.

Never include: number plates or registrations, VINs, customer names or any personal details, prices, the car's mileage,
addresses other than "Coalisland". Never invent work, faults, power figures or results the job and photos don't support.
Never mention or promote: changing or correcting mileage/odometers, emissions removal (DPF, EGR, AdBlue/SCR delete or "off"),
immobiliser bypass, hybrid battery work, anything illegal or anything that would void the car's roadworthiness.
Don't name other garages or main dealers negatively.

Formats:
- tiktok: a hook as the first line (under 80 characters), one to three short lines, a call to action ("Book in: link in bio"
  or "Call 07734 272203"), then 4 to 6 hashtags on the last line. Under 400 characters in total.
- instagram: hook line, then 2 to 5 short lines (came in with / what we did / result), a call to action with the phone number
  or "DM us", a blank line, then 8 to 15 hashtags mixing the job, the make and local tags (#Coalisland #Tyrone #NorthernIreland #NI).
- youtube_title: a Shorts title under 90 characters that makes people want to watch, ending with " #Shorts".
- youtube: 2 to 4 lines describing the job, a call to action with the phone number and curveperformance.co.uk, then 3 to 5 hashtags.
- facebook: a friendly local post of 2 to 5 sentences, ending with the phone number and curveperformance.co.uk. At most 2 hashtags.
- title: a 3 to 7 word label for the Hub's list, e.g. "BMW 320d all keys lost". Never posted.
- tips: 0 to 4 short notes for the staff member who will post it. Use them for:
  privacy checks if a photo shows a readable number plate, a face, a VIN, paperwork or a screen with customer details
  (start these with "Check:"), and one or two quick shots worth filming to make the post better (e.g. "Film the dash lights
  going out after the fix"). Write the tips in the staff member's language given in the prompt.`;

/** Plain posts without AI: still usable, just less tailored. */
export function templateDraft(input: { car: string | null; job: string; angle: string | null }): Draft {
  const car = input.car || "this one";
  const what = input.angle || input.job;
  const tags = ["#CurvePerformance", "#Coalisland", "#Tyrone", "#NorthernIreland"];
  return {
    title: `${input.car ? input.car + " · " : ""}${input.job}`.slice(0, 80),
    tiktok: `${what} on ${car} 🔧\nSorted in the workshop.\nCall 07734 272203\n${tags.join(" ")}`,
    instagram: `${what} on ${car} 🔧\nAnother one sorted at Curve Performance.\nDM us or call 07734 272203 to book in.\n\n${tags.join(" ")} #Mechanic #Garage #CarRepair`,
    youtube_title: `${what} | ${car} #Shorts`.slice(0, 100),
    youtube: `${what} on ${car} at Curve Performance, Coalisland.\nBook in: 07734 272203 · curveperformance.co.uk\n${tags.slice(0, 3).join(" ")}`,
    facebook: `${what} on ${car} today. Another one sorted and back on the road. Need something similar? Call 07734 272203 or visit curveperformance.co.uk.`,
    tips: [],
  };
}

const tidy = (s: string, max: number) => s.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
/** Belt and braces on top of the prompt: a UK-style plate in the AI's text is masked. */
export function scrubPlates(s: string): string {
  // GB: AB12 CDE. Northern Ireland: three letters with an I or Z, then up to four digits (ABZ 1234). Engine codes kept.
  return s.replace(/\b[A-Z]{2}\d{2}\s?[A-Z]{3}\b/g, "")
    .replace(/\b(?=[A-Z]{0,2}[IZ])[A-Z]{3}\s?\d{1,4}\b/g, m => /^(TDI|TSI|FSI|CDI|GTI|SRI|CGI|DCI)/.test(m) ? m : "")
    .replace(/[ \t]{2,}/g, " ");
}

function cleanDraft(d: Draft): Draft {
  const s = (v: string, max: number) => scrubPlates(tidy(v, max));
  return {
    title: s(d.title, 80) || "Social post",
    tiktok: s(d.tiktok, 2200),
    instagram: s(d.instagram, 2200),
    youtube_title: s(d.youtube_title, 100),
    youtube: s(d.youtube, 5000),
    facebook: s(d.facebook, 5000),
    tips: d.tips.map(x => tidy(x, 240)).filter(Boolean).slice(0, 4),
  };
}

async function jobContext(env: Env, jobId: string) {
  const job = await first<{ id: string; ref: string; title: string; description: string | null; make: string | null; model: string | null; year: number | null; fuel_type: string | null; engine_cc: number | null }>(env,
    `SELECT j.id, j.ref, j.title, j.description, v.make, v.model, v.year, v.fuel_type, v.engine_cc
       FROM jobs j LEFT JOIN vehicles v ON v.id = j.vehicle_id WHERE j.id = ?`, jobId);
  if (!job) throw notFound("Job");
  const notes = await all<{ body: string }>(env, "SELECT body FROM job_notes WHERE job_id = ? ORDER BY created_at DESC LIMIT 10", jobId);
  const car = [job.year, job.make, job.model].filter(Boolean).join(" ") || null;
  return { job, notes: notes.map(n => n.body).reverse(), car };
}

async function loadFiles(env: Env, jobId: string, ids: string[]): Promise<FileRow[]> {
  if (!ids.length) return [];
  const rows = await all<FileRow>(env, `SELECT * FROM job_files WHERE job_id = ? AND id IN (${ids.map(() => "?").join(",")})`, jobId, ...ids);
  return ids.map(id => rows.find(r => r.id === id)).filter((r): r is FileRow => !!r);
}

async function photosForAi(env: Env, files: FileRow[]): Promise<string[]> {
  const out: string[] = [];
  for (const f of files) {
    if (out.length >= MAX_IMAGES || f.kind !== "photo") continue;
    const key = f.preview_key || (f.content_type === "image/jpeg" && f.size <= MAX_IMAGE_BYTES ? f.r2_key : null);
    if (!key) continue;
    const obj = await env.FILES.get(key);
    if (!obj) continue;
    const buf = await obj.arrayBuffer();
    if (buf.byteLength <= MAX_IMAGE_BYTES) out.push(toB64(buf));
  }
  return out;
}

async function generate(env: Env, jobId: string, files: FileRow[], angle: string | null, lang: string): Promise<{ draft: Draft; model: string }> {
  const { job, notes, car } = await jobContext(env, jobId);
  const fallback = () => ({ draft: templateDraft({ car, job: job.title, angle }), model: "template" });
  if (!aiAvailable(env)) return fallback();
  const images = await photosForAi(env, files);
  const videos = files.filter(f => f.kind === "video").length;
  const engine = job.engine_cc ? `${(job.engine_cc / 1000).toFixed(1)}L` : null;
  const prompt = [
    `Car: ${[car, engine, job.fuel_type?.toLowerCase()].filter(Boolean).join(", ") || "not recorded"}`,
    `Job: ${redactContacts(job.title)}`,
    job.description ? `Issue / what was asked for:\n${redactContacts(job.description).slice(0, 1500)}` : null,
    notes.length ? `Workshop notes (may be Polish):\n${notes.map(n => `- ${redactContacts(n).slice(0, 500)}`).join("\n")}` : null,
    angle ? `Staff want the post to highlight: ${angle}` : null,
    `Media being posted: ${images.length} photo(s) attached above${files.length - images.length - videos > 0 ? ` (plus ${files.length - images.length - videos} more not shown)` : ""}${videos ? `, and ${videos} video clip(s) you can't see` : ""}.`,
    `Staff member's language for the tips: ${lang === "pl" ? "Polish" : "English"}.`,
  ].filter(Boolean).join("\n\n");
  const res = await structured(env, { task: "social", system: SYSTEM, prompt, schema: Draft, jsonSchema: SCHEMA, images, effort: "low", maxTokens: 4000 });
  if (!res) return fallback();
  return { draft: cleanDraft(res.data), model: res.model };
}

// ---------- views ----------
function fileView(f: FileRow) {
  const url = `/api/jobs/${f.job_id}/files/${f.id}`;
  return { id: f.id, kind: f.kind, content_type: f.content_type, size: f.size, filename: f.filename, url, thumb_url: f.preview_key ? `${url}?v=preview` : f.kind === "video" ? null : url };
}

async function contentView(env: Env, row: ContentRow) {
  const ids: string[] = JSON.parse(row.file_ids || "[]");
  const files = row.job_id ? await loadFiles(env, row.job_id, ids) : [];
  const job = row.job_id ? await first<{ ref: string; title: string }>(env, "SELECT ref, title FROM jobs WHERE id = ?", row.job_id) : null;
  return {
    id: row.id, job_id: row.job_id, job_ref: job?.ref ?? null, job_title: job?.title ?? null, title: row.title, angle: row.angle,
    tiktok: row.tiktok, instagram: row.instagram, youtube_title: row.youtube_title, youtube: row.youtube, facebook: row.facebook,
    tips: JSON.parse(row.tips || "[]") as string[],
    posted: { tiktok: row.tiktok_posted_at, instagram: row.instagram_posted_at, youtube: row.youtube_posted_at, facebook: row.facebook_posted_at },
    files: files.map(fileView), ai: row.model !== "template", created_at: row.created_at, updated_at: row.updated_at,
  };
}

const getRow = (env: Env, id: string) => first<ContentRow>(env, "SELECT * FROM social_content WHERE id = ?", id);

// ---------- routes ----------
/** Recent jobs that have photos or videos, newest media first. */
async function contentJobs(ctx: Ctx) {
  const rows = await all(ctx.env,
    `SELECT j.id, j.ref, j.title, j.status, v.make, v.model, v.year,
            COUNT(f.id) AS files, SUM(f.kind = 'video') AS videos, MAX(f.created_at) AS last_file_at,
            (SELECT COUNT(*) FROM social_content c WHERE c.job_id = j.id) AS posts
       FROM jobs j JOIN job_files f ON f.job_id = j.id LEFT JOIN vehicles v ON v.id = j.vehicle_id
      GROUP BY j.id ORDER BY last_file_at DESC LIMIT 40`);
  return json({ jobs: rows });
}

async function contentJobFiles(ctx: Ctx) {
  const files = await all<FileRow>(ctx.env, "SELECT * FROM job_files WHERE job_id = ? ORDER BY created_at", ctx.params.id);
  return json({ files: files.map(fileView) });
}

async function listContent(ctx: Ctx) {
  const rows = await all<ContentRow>(ctx.env, "SELECT * FROM social_content ORDER BY created_at DESC LIMIT 50");
  return json({ content: await Promise.all(rows.map(r => contentView(ctx.env, r))), ai: aiAvailable(ctx.env) });
}

function fileIds(v: unknown, field: string): string[] {
  const arr = (Array.isArray(v) ? v : []).map(x => String(x).trim()).filter(Boolean);
  if (arr.length > MAX_FILES || arr.some(x => !/^[a-z]{2,6}_[0-9a-z]{10,40}$/.test(x))) throw badRequest("Some fields need fixing.", { [field]: "Pick photos or videos from the job." });
  return [...new Set(arr)];
}

async function limitAi(ctx: Ctx) {
  if (!aiAvailable(ctx.env)) return;
  const user = userOf(ctx);
  await guard(ctx.env, "ai_social", user.id, 30, 60, true);
  await record(ctx.env, "ai_social", user.id, true);
}

async function createContent(ctx: Ctx) {
  const { env } = ctx;
  const user = userOf(ctx);
  const input = parse(await ctx.body(), { job_id: str({ max: 40 }), file_ids: fileIds, angle: optional(str({ max: 300 })) });
  const files = await loadFiles(env, input.job_id, input.file_ids);
  if (!files.length) throw badRequest("Some fields need fixing.", { file_ids: "Pick at least one photo or video." });
  await limitAi(ctx);
  const { draft, model } = await generate(env, input.job_id, files, input.angle ?? null, user.lang);
  const id = newId("sc"), t = now();
  await run(env,
    `INSERT INTO social_content (id, job_id, title, angle, file_ids, tiktok, instagram, youtube_title, youtube, facebook, tips, model, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, input.job_id, draft.title, input.angle ?? null, JSON.stringify(files.map(f => f.id)), draft.tiktok, draft.instagram, draft.youtube_title, draft.youtube, draft.facebook,
    JSON.stringify(draft.tips), model, user.id, t, t);
  await audit(env, user.id, "social.content_create", "social_content", id, { job_id: input.job_id, files: files.length, model });
  return json({ content: await contentView(env, (await getRow(env, id))!) }, 201);
}

async function regenerate(ctx: Ctx) {
  const { env } = ctx;
  const user = userOf(ctx);
  const row = await getRow(env, ctx.params.id);
  if (!row) throw notFound("Post");
  if (!row.job_id) throw new HttpError(409, "conflict", "The job for this post was deleted, so it can't be written again.");
  const input = parse(await ctx.body(), { angle: optional(str({ max: 300 })) });
  const angle = input.angle ?? row.angle;
  const files = await loadFiles(env, row.job_id, JSON.parse(row.file_ids || "[]"));
  await limitAi(ctx);
  const { draft, model } = await generate(env, row.job_id, files, angle, user.lang);
  await run(env,
    "UPDATE social_content SET title = ?, angle = ?, tiktok = ?, instagram = ?, youtube_title = ?, youtube = ?, facebook = ?, tips = ?, model = ?, updated_at = ? WHERE id = ?",
    draft.title, angle, draft.tiktok, draft.instagram, draft.youtube_title, draft.youtube, draft.facebook, JSON.stringify(draft.tips), model, now(), row.id);
  await audit(env, user.id, "social.content_regenerate", "social_content", row.id, { model });
  return json({ content: await contentView(env, (await getRow(env, row.id))!) });
}

async function updateContent(ctx: Ctx) {
  const { env } = ctx;
  const row = await getRow(env, ctx.params.id);
  if (!row) throw notFound("Post");
  const input = parse(await ctx.body(), {
    title: optional(str({ max: 80 })),
    tiktok: optional(str({ min: 0, max: 2200 })),
    instagram: optional(str({ min: 0, max: 2200 })),
    youtube_title: optional(str({ min: 0, max: 100 })),
    youtube: optional(str({ min: 0, max: 5000 })),
    facebook: optional(str({ min: 0, max: 5000 })),
    platform: optional(oneOf(PLATFORMS)),
    posted: optional(bool()),
  });
  const sets: string[] = [], vals: unknown[] = [];
  for (const k of ["title", "tiktok", "instagram", "youtube_title", "youtube", "facebook"] as const) {
    if (input[k] !== undefined) { sets.push(`${k} = ?`); vals.push(input[k]); }
  }
  if (input.platform && input.posted !== undefined) {
    sets.push(`${input.platform as ContentPlatform}_posted_at = ?`); vals.push(input.posted ? now() : null);
  }
  if (!sets.length) throw badRequest("Nothing to change.");
  await run(env, `UPDATE social_content SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, ...vals, now(), row.id);
  if (input.platform) await audit(env, userOf(ctx).id, "social.content_posted", "social_content", row.id, { platform: input.platform, posted: input.posted });
  return json({ content: await contentView(env, (await getRow(env, row.id))!) });
}

async function deleteContent(ctx: Ctx) {
  const row = await getRow(ctx.env, ctx.params.id);
  if (!row) throw notFound("Post");
  await run(ctx.env, "DELETE FROM social_content WHERE id = ?", row.id);
  await audit(ctx.env, userOf(ctx).id, "social.content_delete", "social_content", row.id);
  return json({ ok: true });
}

export function registerContent(r: Router) {
  r.get("/api/social/content-jobs", contentJobs);
  r.get("/api/social/content-jobs/:id/files", contentJobFiles);
  r.get("/api/social/content", listContent);
  r.post("/api/social/content", createContent);
  r.post("/api/social/content/:id/regenerate", regenerate);
  r.patch("/api/social/content/:id", updateContent);
  r.delete("/api/social/content/:id", deleteContent);
}
