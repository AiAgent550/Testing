// Writing up the labour on an invoice: from the job (title, issue, notes, flags), the parts on the invoice and
// whatever the mechanic typed (English or Polish), Claude writes a professional English title and a work list in
// the Curve Performance style, plus a common-sense range of hours for the job. The mechanic sets the price.
import { z } from "zod";
import type { Env } from "../../lib/env";
import { structured } from "../ai/client";

export const LabourDraft = z.object({
  title: z.string(),
  work: z.array(z.string()),
  hours_low: z.number().nullable(),
  hours_high: z.number().nullable(),
  note: z.string().nullable(),
});
export type LabourDraft = z.infer<typeof LabourDraft>;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "work", "hours_low", "hours_high", "note"],
  properties: {
    title: { type: "string" },
    work: { type: "array", items: { type: "string" } },
    hours_low: { anyOf: [{ type: "number" }, { type: "null" }] },
    hours_high: { anyOf: [{ type: "number" }, { type: "null" }] },
    note: { anyOf: [{ type: "string" }, { type: "null" }] },
  },
};

const SYSTEM = `You write the labour section of a customer invoice for Curve Performance, an independent garage in Northern Ireland
(Mercedes-Benz, VAG and BMW specialists; servicing, timing belts and chains, brakes, keys, coding, remapping).
Always write in British English for the customer, even when the mechanic's notes are in Polish or another language.

Return:
- title: one line naming the job and the car, e.g. "Timing belt and oil pump belt replacement, Peugeot 308 1.2 PureTech"
  or "Full service and front brake pads, Mercedes-Benz E220 CDI". No prices, no reg.
- work: 3 to 9 short lines of work actually carried out, past tense, plain and professional, each starting with a capital
  letter and no full stop, e.g. "Timing belt kit and water pump replaced", "Front brake discs and pads replaced",
  "Road tested; fault memory checked and cleared". Group related parts into one line. Only include work supported by
  the parts list or the mechanic's notes; never invent repairs. A final line about road testing/checks is fine.
- hours_low / hours_high: a realistic range of workshop hours an experienced independent mechanic would book for this
  work on this car (typical trade times, including access such as engine-out jobs). null if you can't judge.
- note: one short sentence for the mechanic (not the customer) if something looks missing or worth checking, else null.`;

export async function draftLabour(env: Env, input: { vehicle: string | null; job: string | null; notes: string[]; flags: string[]; parts: string[]; typed: string | null }): Promise<LabourDraft | null> {
  const prompt = [
    `Vehicle: ${input.vehicle || "unknown"}`,
    `Job title: ${input.job || "-"}`,
    input.parts.length ? `Parts on the invoice:\n${input.parts.map(p => `- ${p}`).join("\n")}` : "Parts on the invoice: none listed",
    input.notes.length ? `Job notes (may be Polish):\n${input.notes.map(n => `- ${n}`).join("\n")}` : null,
    input.flags.length ? `Status flags: ${input.flags.join(", ")}` : null,
    input.typed ? `What the mechanic says was done (may be Polish):\n${input.typed}` : null,
  ].filter(Boolean).join("\n\n");
  const res = await structured(env, { task: "writeup", system: SYSTEM, prompt, schema: LabourDraft, jsonSchema: SCHEMA, effort: "low", maxTokens: 4000 });
  if (!res) return null;
  const d = res.data;
  return { ...d, title: d.title.trim().slice(0, 160), work: d.work.map(w => w.trim().replace(/^[•\-–]\s*/, "").replace(/\.$/, "")).filter(Boolean).slice(0, 12) };
}

/** The invoice line text: title, then one bullet per line of work (the PDF prints these under the title). */
export const labourText = (d: Pick<LabourDraft, "title" | "work">) => [d.title, ...d.work.map(w => `• ${w}`)].join("\n");
