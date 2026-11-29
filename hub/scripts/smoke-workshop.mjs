// End-to-end checks for job timers, job types and diagnostic tools with fees.
import { checker, signIn } from "./hubclient.mjs";

const { check, done } = checker("workshop");
const call = await signIn();
const a = (await call("/api/jobs", { method: "POST", body: { title: "Timing belt", reg: "FE20USY" } })).data.job.id;
const b = (await call("/api/jobs", { method: "POST", body: { title: "Service" } })).data.job.id;

const s1 = await call(`/api/jobs/${a}/timer/start`, { method: "POST" });
check("timer starts", s1.status === 200 && !!s1.data.running_mine, s1.data);
const s2 = await call(`/api/jobs/${b}/timer/start`, { method: "POST" });
check("starting another job pauses the first", s2.data.paused_job_id === a && !!s2.data.running_mine);
const wa = await call(`/api/jobs/${a}/workshop`);
check("first job no longer running", wa.data.running_mine === null && wa.data.entries.length === 1 && !!wa.data.entries[0].ended_at);
const mine = await call("/api/timer/mine");
check("my running timer is the second job", mine.data.running?.job_id === b);
const p = await call(`/api/jobs/${b}/timer/pause`, { method: "POST" });
check("pause stops it", p.data.running_mine === null);
await new Promise(r => setTimeout(r, 2200));
const again = await call(`/api/jobs/${b}/timer/start`, { method: "POST" });
check("restarting keeps the earlier time in my total", again.data.my_seconds >= p.data.my_seconds && again.data.entries.length === 2, { before: p.data.my_seconds, after: again.data.my_seconds });
await call(`/api/jobs/${b}/timer/pause`, { method: "POST" });
const add = await call(`/api/jobs/${a}/time`, { method: "POST", body: { minutes: 90, day: "2026-11-28" } });
check("time added by hand", add.status === 201 && add.data.total_seconds >= 5400 && add.data.entries.some(e => e.manual === 1));
const del = await call(`/api/jobs/${a}/time/${add.data.entries.find(e => e.manual === 1).id}`, { method: "DELETE" });
check("time entry deleted", del.status === 200 && del.data.total_seconds < 5400);

const cat = await call(`/api/jobs/${a}`, { method: "PATCH", body: { category: "mechanical" } });
check("job type saved", cat.data.job.category === "mechanical", cat.data);
const badCat = await call(`/api/jobs/${a}`, { method: "PATCH", body: { category: "nonsense" } });
check("unknown job type refused", badCat.status === 400);

const tools = await call("/api/equipment");
check("tools listed with Launch at £30", tools.data.equipment.some(e => e.name === "Launch" && e.fee_pence === 3000));
const used = await call(`/api/jobs/${a}/equipment`, { method: "POST", body: { equipment_id: "eqp_launch" } });
const used2 = await call(`/api/jobs/${a}/equipment`, { method: "POST", body: { equipment_id: "eqp_flex" } });
check("tools ticked on the job", used2.data.equipment.length === 2 && used2.data.equipment_fee_pence === 3000, used2.data);
const fee = await call("/api/equipment/eqp_flex", { method: "PATCH", body: { fee_pence: 5000 } });
check("tool price changed in settings", fee.data.equipment.fee_pence === 5000);
const pre = await call(`/api/documents/prefill/${a}`);
const lab = pre.data.lines.find(l => l.kind === "labour");
check("invoice gets a diagnostics labour line with the fee at the time", lab && lab.unit_pence === 3000 && lab.description.includes("Launch"), pre.data.lines);
const un = await call(`/api/jobs/${a}/equipment/eqp_launch`, { method: "DELETE" });
check("tool unticked", un.data.equipment.length === 1);

await call(`/api/jobs/${a}/timer/start`, { method: "POST" });
await call(`/api/jobs/${a}`, { method: "PATCH", body: { status: "in_progress" } });
await call(`/api/jobs/${a}`, { method: "PATCH", body: { status: "completed" } });
const after = await call(`/api/jobs/${a}/workshop`);
check("completing the job stops its timers", after.data.running_mine === null);
done();
