// End-to-end checks for deleting a job: files and parts go, a live invoice blocks it, parts can be kept as an expense.
import { checker, signIn } from "./hubclient.mjs";

const { check, done } = checker("deletejob");
const call = await signIn();

const job = await call("/api/jobs", { method: "POST", body: { title: "Service + Front Pads", reg: "LN14FUW" } });
const J = job.data.job.id;
const jpeg = new Uint8Array(2048); jpeg.set([0xff, 0xd8, 0xff, 0xe0], 0);
const fd = new FormData(); fd.append("file", new Blob([jpeg], { type: "image/jpeg" }), "a.jpg");
const photo = await call(`/api/jobs/${J}/files`, { method: "POST", body: fd });
check("photo added", photo.status === 201, photo.data);
const part = await call(`/api/jobs/${J}/parts`, { method: "POST", body: { description: "Brake pads", qty: 1, cost_pence: 4000, markup_pct: 12 } });
check("part added", part.status === 201 || part.status === 200, part.data);
const note = await call(`/api/jobs/${J}/notes`, { method: "POST", body: { body: "Our own car" } });
check("note added", note.status === 201, note.data);

const inv = await call("/api/documents", { method: "POST", body: { kind: "invoice", job_id: J, bill_name: "X", lines: [{ kind: "labour", description: "Labour", qty: 1, unit_pence: 100 }] } });
await call(`/api/documents/${inv.data.document.id}/status`, { method: "POST", body: { status: "sent" } });
const blocked = await call(`/api/jobs/${J}`, { method: "DELETE" });
check("a sent invoice blocks deleting", blocked.status === 409 && /Void the invoice first/.test(blocked.data.error?.message || JSON.stringify(blocked.data)), blocked.data);
await call(`/api/documents/${inv.data.document.id}/status`, { method: "POST", body: { status: "void" } });

const del = await call(`/api/jobs/${J}`, { method: "DELETE", body: { parts_to_expense: true } });
check("job deleted with parts kept as an expense", del.status === 200 && del.data.expense_pence === 4000, del.data);
const gone = await call(`/api/jobs/${J}`);
check("job is gone", gone.status === 404);
const file = await call(photo.data.file.url);
check("its photo is gone", file.status === 404, file.status);
const ex = await call("/api/expenses");
check("expense recorded", ex.data.expenses.some(e => e.id === del.data.expense_id && e.amount_pence === 4000 && e.category === "parts"), ex.data);

const job2 = await call("/api/jobs", { method: "POST", body: { title: "Mistake" } });
const del2 = await call(`/api/jobs/${job2.data.job.id}`, { method: "DELETE" });
check("plain delete with no body", del2.status === 200 && del2.data.expense_id === null, del2.data);
done();
