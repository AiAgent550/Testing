// End-to-end checks for the parts inbox and a job's parts. Locally there's no AI key, so an uploaded PDF is filed
// as "couldn't read" (the real reading is covered by test/parts.test.ts helpers and checked live).
import { checker, signIn } from "./hubclient.mjs";

const { check, done } = checker("parts");
const call = await signIn();

const job = await call("/api/jobs", { method: "POST", body: { title: "Timing chain", reg: "YB62NNR" } });
const J = job.data.job.id;

const notPdf = new FormData(); notPdf.append("file", new Blob([Buffer.from("hello, not a pdf")], { type: "application/pdf" }), "x.pdf");
const bad = await call("/api/parts/upload", { method: "POST", body: notPdf });
check("non-PDF refused", bad.status === 415, bad.data);

const pdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
const fd = new FormData(); fd.append("file", new Blob([pdf], { type: "application/pdf" }), "DAS1.pdf");
const up = await call("/api/parts/upload", { method: "POST", body: fd });
check("PDF filed (unreadable without AI locally)", up.status === 201 && up.data.invoice?.status === "failed", up.data);
const list = await call("/api/parts?status=open");
check("listed as waiting", list.data.invoices.some(i => i.id === up.data.invoice.id) && list.data.open >= 1);
const pdfRes = await call(`/api/parts/${up.data.invoice.id}/pdf`);
check("original PDF served", pdfRes.status === 200 && pdfRes.res.headers.get("content-type") === "application/pdf");
const rej = await call(`/api/parts/${up.data.invoice.id}/reject`, { method: "POST" });
check("rejected", rej.status === 200);

const add = await call(`/api/jobs/${J}/parts`, { method: "POST", body: { description: "Engine oil 5W-30 (5 L)", qty: 1, cost_pence: 4000, markup_pct: 12 } });
check("part added by hand with markup", add.status === 201 && add.data.part.price_pence === 4480, add.data);
const parts = await call(`/api/jobs/${J}/parts`);
check("job parts totals", parts.data.totals.cost_pence === 4000 && parts.data.totals.profit_pence === 480, parts.data.totals);
const pre = await call(`/api/documents/prefill/${J}`);
check("new invoice starts with the job's parts", pre.data.lines?.length === 1 && pre.data.lines[0].unit_pence === 4480 && pre.data.lines[0].cost_pence === 4000, pre.data);
const del = await call(`/api/jobs/${J}/parts/${add.data.part.id}`, { method: "DELETE" });
check("part removed", del.status === 200);
const overview = await call("/api/system/overview");
check("overview counts parts waiting", typeof overview.data.counts.openParts === "number");

done();
