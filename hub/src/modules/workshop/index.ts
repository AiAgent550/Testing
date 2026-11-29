// Module: workshop. Time on jobs (start / pause per person, one running timer each, hand corrections) and the
// diagnostic tools used on a job, each with a fee that goes onto the job's labour. Job types live on the job itself.
import type { Module } from "../types";
import type { Ctx } from "../../lib/router";
import { userOf } from "../../lib/router";
import type { Env } from "../../lib/env";
import { audit } from "../../lib/audit";
import { all, first, newId, now, run } from "../../lib/db";
import { badRequest, json, notFound } from "../../lib/http";
import { bool, int, optional, parse, str } from "../../lib/validate";
import { notify } from "../notifications";

interface Entry { id: string; job_id: string; user_id: string; started_at: string; ended_at: string | null; manual: number; reminded_at: string | null; created_at: string }

export const seconds = (e: Pick<Entry, "started_at" | "ended_at">, at = Date.now()) =>
  Math.max(0, Math.round(((e.ended_at ? Date.parse(e.ended_at) : at) - Date.parse(e.started_at)) / 1000));

async function mustJob(ctx: Ctx) {
  const j = await first<{ id: string; ref: string; title: string }>(ctx.env, "SELECT id, ref, title FROM jobs WHERE id = ?", ctx.params.id);
  if (!j) throw notFound("Job");
  return j;
}

/** Stops every running timer on a job (used when the job is completed or cancelled). */
export async function stopJobTimers(env: Env, jobId: string): Promise<void> {
  await run(env, "UPDATE time_entries SET ended_at = ? WHERE job_id = ? AND ended_at IS NULL", now(), jobId);
}

/** Time and tools for one job, as the job page shows them. */
export async function jobWorkshop(env: Env, jobId: string, userId: string) {
  const [entries, used] = await Promise.all([
    all<Entry & { user_name: string }>(env, "SELECT t.*, u.name AS user_name FROM time_entries t JOIN users u ON u.id = t.user_id WHERE t.job_id = ? ORDER BY t.started_at DESC", jobId),
    all<{ equipment_id: string; name: string; fee_pence: number }>(env, "SELECT je.equipment_id, e.name, je.fee_pence FROM job_equipment je JOIN equipment e ON e.id = je.equipment_id WHERE je.job_id = ? ORDER BY e.position", jobId),
  ]);
  const byUser = new Map<string, { user_id: string; name: string; seconds: number }>();
  for (const e of entries) {
    const b = byUser.get(e.user_id) ?? { user_id: e.user_id, name: e.user_name, seconds: 0 };
    b.seconds += seconds(e); byUser.set(e.user_id, b);
  }
  return {
    entries: entries.slice(0, 50).map(e => ({ ...e, seconds: seconds(e) })),
    total_seconds: [...byUser.values()].reduce((n, b) => n + b.seconds, 0),
    by_user: [...byUser.values()],
    running_mine: entries.find(e => e.user_id === userId && !e.ended_at) ?? null,
    my_seconds: byUser.get(userId)?.seconds ?? 0, // this person's whole time on the job, running timer included
    running_others: entries.filter(e => e.user_id !== userId && !e.ended_at).map(e => ({ id: e.id, user_name: e.user_name, started_at: e.started_at })),
    equipment: used,
    equipment_fee_pence: used.reduce((n, u) => n + u.fee_pence, 0),
  };
}

async function getWorkshop(ctx: Ctx) {
  await mustJob(ctx);
  return json(await jobWorkshop(ctx.env, ctx.params.id, userOf(ctx).id));
}

// ---------- timer ----------
async function start(ctx: Ctx) {
  const user = userOf(ctx);
  const job = await mustJob(ctx);
  const t = now();
  // One running timer per person: starting this job pauses whatever else they were on.
  const running = await first<Entry>(ctx.env, "SELECT * FROM time_entries WHERE user_id = ? AND ended_at IS NULL", user.id);
  if (running?.job_id === job.id) return json(await jobWorkshop(ctx.env, job.id, user.id));
  if (running) await run(ctx.env, "UPDATE time_entries SET ended_at = ? WHERE id = ?", t, running.id);
  await run(ctx.env, "INSERT INTO time_entries (id, job_id, user_id, started_at, created_at) VALUES (?, ?, ?, ?, ?)", newId("tme"), job.id, user.id, t, t);
  await audit(ctx.env, user.id, "time.start", "job", job.id, { paused_job: running?.job_id ?? null });
  return json({ ...(await jobWorkshop(ctx.env, job.id, user.id)), paused_job_id: running?.job_id ?? null });
}

async function pause(ctx: Ctx) {
  const user = userOf(ctx);
  const job = await mustJob(ctx);
  await run(ctx.env, "UPDATE time_entries SET ended_at = ? WHERE job_id = ? AND user_id = ? AND ended_at IS NULL", now(), job.id, user.id);
  await audit(ctx.env, user.id, "time.pause", "job", job.id, {});
  return json(await jobWorkshop(ctx.env, job.id, user.id));
}

/** Adds time by hand ("forgot to start: 2 h this morning"), for yourself or the other person. */
async function addTime(ctx: Ctx) {
  const user = userOf(ctx);
  const job = await mustJob(ctx);
  const input = parse(await ctx.body(), { minutes: int({ min: 1, max: 24 * 60 }), user_id: optional(str({ max: 64 })), day: optional(str({ max: 10 })) });
  const who = input.user_id ?? user.id;
  if (!(await first(ctx.env, "SELECT 1 AS ok FROM users WHERE id = ?", who))) throw badRequest("Some fields need fixing.", { user_id: "Pick someone from the list." });
  if (input.day && !/^\d{4}-\d{2}-\d{2}$/.test(input.day)) throw badRequest("Some fields need fixing.", { day: "Use the format YYYY-MM-DD." });
  const end = input.day ? new Date(`${input.day}T17:00:00Z`) : new Date();
  const startAt = new Date(end.getTime() - input.minutes * 60000);
  const id = newId("tme");
  await run(ctx.env, "INSERT INTO time_entries (id, job_id, user_id, started_at, ended_at, manual, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)",
    id, job.id, who, startAt.toISOString(), end.toISOString(), now());
  await audit(ctx.env, user.id, "time.add", "job", job.id, { entry_id: id, user_id: who, minutes: input.minutes });
  return json(await jobWorkshop(ctx.env, job.id, user.id), 201);
}

async function deleteTime(ctx: Ctx) {
  const user = userOf(ctx);
  const e = await first<Entry>(ctx.env, "SELECT * FROM time_entries WHERE id = ? AND job_id = ?", ctx.params.entryId, ctx.params.id);
  if (!e) throw notFound("Time entry");
  await run(ctx.env, "DELETE FROM time_entries WHERE id = ?", e.id);
  await audit(ctx.env, user.id, "time.delete", "job", e.job_id, { entry_id: e.id, user_id: e.user_id, seconds: seconds(e) });
  return json(await jobWorkshop(ctx.env, e.job_id, user.id));
}

/** The timer the signed-in person has running, wherever it is (for the job list and Today). */
async function mine(ctx: Ctx) {
  const e = await first<Entry & { ref: string; title: string; reg: string | null }>(ctx.env,
    `SELECT t.*, j.ref, j.title, v.reg FROM time_entries t JOIN jobs j ON j.id = t.job_id LEFT JOIN vehicles v ON v.id = j.vehicle_id
      WHERE t.user_id = ? AND t.ended_at IS NULL`, userOf(ctx).id);
  return json({ running: e ? { ...e, seconds: seconds(e) } : null });
}

// ---------- diagnostic tools ----------
async function listEquipment(ctx: Ctx) {
  return json({ equipment: await all(ctx.env, "SELECT id, name, fee_pence, active, position FROM equipment ORDER BY active DESC, position, name") });
}

async function addEquipment(ctx: Ctx) {
  const user = userOf(ctx);
  const input = parse(await ctx.body(), { name: str({ max: 60 }), fee_pence: int({ min: 0, max: 100000 }) });
  const id = newId("eqp"), t = now();
  const pos = (await first<{ n: number }>(ctx.env, "SELECT COALESCE(MAX(position), 0) + 1 AS n FROM equipment"))?.n ?? 1;
  await run(ctx.env, "INSERT INTO equipment (id, name, fee_pence, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", id, input.name, input.fee_pence, pos, t, t);
  await audit(ctx.env, user.id, "equipment.add", "equipment", id, input);
  return json({ equipment: await first(ctx.env, "SELECT * FROM equipment WHERE id = ?", id) }, 201);
}

async function updateEquipment(ctx: Ctx) {
  const user = userOf(ctx);
  const e = await first<{ id: string }>(ctx.env, "SELECT id FROM equipment WHERE id = ?", ctx.params.id);
  if (!e) throw notFound("Tool");
  const input = parse(await ctx.body(), { name: optional(str({ max: 60 })), fee_pence: optional(int({ min: 0, max: 100000 })), active: optional(bool()) });
  await run(ctx.env, "UPDATE equipment SET name = COALESCE(?, name), fee_pence = COALESCE(?, fee_pence), active = COALESCE(?, active), updated_at = ? WHERE id = ?",
    input.name ?? null, input.fee_pence ?? null, input.active === undefined ? null : input.active ? 1 : 0, now(), e.id);
  await audit(ctx.env, user.id, "equipment.update", "equipment", e.id, input);
  return json({ equipment: await first(ctx.env, "SELECT * FROM equipment WHERE id = ?", e.id) });
}

async function useEquipment(ctx: Ctx) {
  const user = userOf(ctx);
  const job = await mustJob(ctx);
  const { equipment_id } = parse(await ctx.body(), { equipment_id: str({ max: 64 }) });
  const e = await first<{ id: string; name: string; fee_pence: number; active: number }>(ctx.env, "SELECT * FROM equipment WHERE id = ?", equipment_id);
  if (!e || !e.active) throw badRequest("Some fields need fixing.", { equipment_id: "Pick a tool from the list." });
  await run(ctx.env, "INSERT INTO job_equipment (job_id, equipment_id, fee_pence, added_by, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(job_id, equipment_id) DO NOTHING",
    job.id, e.id, e.fee_pence, user.id, now());
  await audit(ctx.env, user.id, "job.equipment_add", "job", job.id, { equipment: e.name, fee_pence: e.fee_pence });
  return json(await jobWorkshop(ctx.env, job.id, user.id));
}

async function unuseEquipment(ctx: Ctx) {
  const user = userOf(ctx);
  const job = await mustJob(ctx);
  await run(ctx.env, "DELETE FROM job_equipment WHERE job_id = ? AND equipment_id = ?", job.id, ctx.params.equipmentId);
  await audit(ctx.env, user.id, "job.equipment_remove", "job", job.id, { equipment_id: ctx.params.equipmentId });
  return json(await jobWorkshop(ctx.env, job.id, user.id));
}

/** Tools used on a job with a fee, for the job's customer invoice. */
export async function equipmentForInvoice(env: Env, jobId: string): Promise<{ names: string[]; fee_pence: number }> {
  const rows = await all<{ name: string; fee_pence: number }>(env, "SELECT e.name, je.fee_pence FROM job_equipment je JOIN equipment e ON e.id = je.equipment_id WHERE je.job_id = ? AND je.fee_pence > 0 ORDER BY e.position", jobId);
  return { names: rows.map(r => r.name), fee_pence: rows.reduce((n, r) => n + r.fee_pence, 0) };
}

// ---------- "still working?" reminders ----------
const ukHour = (d = new Date()) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hour12: false }).format(d));

async function remind(env: Env) {
  const running = await all<Entry & { ref: string; reg: string | null }>(env,
    `SELECT t.*, j.ref, v.reg FROM time_entries t JOIN jobs j ON j.id = t.job_id LEFT JOIN vehicles v ON v.id = j.vehicle_id
      WHERE t.ended_at IS NULL AND t.reminded_at IS NULL`);
  const late = ukHour() >= 19;
  for (const e of running) {
    const hours = seconds(e) / 3600;
    if (hours < 10 && !(late && hours >= 1)) continue;
    await run(env, "UPDATE time_entries SET reminded_at = ? WHERE id = ?", now(), e.id);
    await notify(env, { kind: "timer_running", actorId: null, onlyUserId: e.user_id, link: `#/jobs/${e.job_id}`, tag: `timer-${e.id}`,
      params: { ref: e.ref, reg: e.reg ?? "", hours: hours.toFixed(1) } });
  }
}

const workshop: Module = {
  name: "workshop",
  register(r) {
    r.get("/api/timer/mine", mine);
    r.get("/api/equipment", listEquipment);
    r.post("/api/equipment", addEquipment);
    r.patch("/api/equipment/:id", updateEquipment);
    r.get("/api/jobs/:id/workshop", getWorkshop);
    r.post("/api/jobs/:id/timer/start", start);
    r.post("/api/jobs/:id/timer/pause", pause);
    r.post("/api/jobs/:id/time", addTime);
    r.delete("/api/jobs/:id/time/:entryId", deleteTime);
    r.post("/api/jobs/:id/equipment", useEquipment);
    r.delete("/api/jobs/:id/equipment/:equipmentId", unuseEquipment);
  },
  async scheduled(env) { await remind(env); },
};
export default workshop;
