// End-to-end checks for the social content studio: a post from a job's photos, editing, ticking off platforms,
// writing again, and what happens when the job goes.
import { checker, signIn } from "./hubclient.mjs";

const { check, done } = checker("social");
const call = await signIn();

const job = await call("/api/jobs", { method: "POST", body: { title: "All keys lost", reg: "YF12XNE" } });
const J = job.data.job.id;
const jpeg = new Uint8Array(4096); jpeg.set([0xff, 0xd8, 0xff, 0xe0], 0);
const ids = [];
for (const n of ["a", "b"]) {
  const fd = new FormData(); fd.append("file", new Blob([jpeg], { type: "image/jpeg" }), `${n}.jpg`);
  const r = await call(`/api/jobs/${J}/files`, { method: "POST", body: fd });
  ids.push(r.data.file.id);
}
const jobs = await call("/api/social/content-jobs");
check("job with photos is listed", jobs.data.jobs.some(j => j.id === J && j.files === 2 && j.posts === 0), jobs.data);
const files = await call(`/api/social/content-jobs/${J}/files`);
check("its photos are listed", files.data.files.length === 2 && files.data.files[0].url.startsWith(`/api/jobs/${J}/files/`), files.data);

const none = await call("/api/social/content", { method: "POST", body: { job_id: J, file_ids: [] } });
check("needs at least one photo", none.status === 400, none.data);
const made = await call("/api/social/content", { method: "POST", body: { job_id: J, file_ids: ids, angle: "Spare key made while you wait" } });
const c = made.data.content;
check("post created with every platform filled", made.status === 201 && c.tiktok && c.instagram && c.youtube_title.includes("#Shorts") && c.facebook.includes("07734 272203") && c.files.length === 2, made.data);
check("no plate in the text", !/YF12/.test(JSON.stringify(c)), c);

const ed = await call(`/api/social/content/${c.id}`, { method: "PATCH", body: { tiktok: "Edited caption #test" } });
check("caption edited", ed.data.content.tiktok === "Edited caption #test", ed.data);
const tick = await call(`/api/social/content/${c.id}`, { method: "PATCH", body: { platform: "tiktok", posted: true } });
check("TikTok ticked off", !!tick.data.content.posted.tiktok && !tick.data.content.posted.facebook, tick.data);
const untick = await call(`/api/social/content/${c.id}`, { method: "PATCH", body: { platform: "tiktok", posted: false } });
check("and unticked", untick.data.content.posted.tiktok === null, untick.data);
const bad = await call(`/api/social/content/${c.id}`, { method: "PATCH", body: { platform: "myspace", posted: true } });
check("unknown platform refused", bad.status === 400, bad.data);

const again = await call(`/api/social/content/${c.id}/regenerate`, { method: "POST", body: {} });
check("written again (edit replaced)", again.status === 200 && again.data.content.tiktok !== "Edited caption #test" && again.data.content.angle === "Spare key made while you wait", again.data);
const list = await call("/api/social/content");
check("post in the list", list.data.content.some(x => x.id === c.id && x.job_ref), list.data);

const del = await call(`/api/jobs/${J}`, { method: "DELETE" });
check("job deleted", del.status === 200, del.data);
const after = await call("/api/social/content");
const kept = after.data.content.find(x => x.id === c.id);
check("post kept without its photos", kept && kept.job_id === null && kept.files.length === 0, kept);
const re = await call(`/api/social/content/${c.id}/regenerate`, { method: "POST", body: {} });
check("can't write again without the job", re.status === 409, re.data);
const gone = await call(`/api/social/content/${c.id}`, { method: "DELETE" });
check("post deleted", gone.status === 200);
done();
