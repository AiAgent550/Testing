// Reading a supplier invoice PDF (Network Auto, eBay receipts, ...) into lines and prices, and the pure helpers
// around it: registration matching, VAT and markup sums. Prices on the customer invoice are what we paid
// INCLUDING VAT (the business isn't VAT registered, so it can't reclaim it) plus a markup.
import { z } from "zod";
import type { Env } from "../../lib/env";
import { structured } from "../ai/client";

export const ExtractedLine = z.object({
  part_number: z.string().nullable(),
  description: z.string(),               // as printed, e.g. "(Febi) Coolant Flange"
  customer_description: z.string(),      // brand and codes removed, sentence case, e.g. "Coolant flange"
  qty: z.number(),
  line_amount: z.number(),               // the line's money as printed (net or gross, see prices_include_vat); 0 when back-ordered
  backordered: z.boolean(),
});
export const Extracted = z.object({
  is_invoice: z.boolean(),
  supplier: z.string().nullable(),
  supplier_ref: z.string().nullable(),
  doc_date: z.string().nullable(),       // YYYY-MM-DD
  reg_raw: z.string().nullable(),
  vehicle_desc: z.string().nullable(),
  is_credit: z.boolean(),
  prices_include_vat: z.boolean(),
  vat_amount: z.number().nullable(),
  total_amount: z.number().nullable(),   // grand total including VAT
  lines: z.array(ExtractedLine),
});
export type Extracted = z.infer<typeof Extracted>;

const str = { type: "string" }, num = { type: "number" }, bool = { type: "boolean" };
const nullable = (t: object) => ({ anyOf: [t, { type: "null" }] });
export const EXTRACT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["is_invoice", "supplier", "supplier_ref", "doc_date", "reg_raw", "vehicle_desc", "is_credit", "prices_include_vat", "vat_amount", "total_amount", "lines"],
  properties: {
    is_invoice: bool, supplier: nullable(str), supplier_ref: nullable(str), doc_date: nullable(str), reg_raw: nullable(str),
    vehicle_desc: nullable(str), is_credit: bool, prices_include_vat: bool, vat_amount: nullable(num), total_amount: nullable(num),
    lines: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["part_number", "description", "customer_description", "qty", "line_amount", "backordered"],
        properties: { part_number: nullable(str), description: str, customer_description: str, qty: num, line_amount: num, backordered: bool },
      },
    },
  },
};

const SYSTEM = `You read car parts invoices and receipts for a UK garage and return their contents as JSON.
- supplier: the company that issued it (e.g. "Network Auto"). supplier_ref: its invoice or order number.
- doc_date: the invoice date as YYYY-MM-DD (UK dates are day/month/year).
- reg_raw: the vehicle registration exactly as printed, usually in "Cust Order No" or on a vehicle line (e.g. "Y B62NNR - INTA"). null if none.
- vehicle_desc: the vehicle line if printed (e.g. "2013 BMW 3 Series 320 2.0"), else null.
- lines: every part line, in order. qty as printed. line_amount is the line total exactly as printed in the last money column
  (for Network Auto that is "Nett Price", which excludes VAT). Back-ordered lines priced 0 have backordered=true and line_amount 0.
- customer_description: a short plain description for the garage's own customer invoice: drop brand names in brackets,
  part numbers and supplier codes; sentence case; e.g. "(Elring) H/Gasket: Bmw N47 (1.45Mm)" -> "Cylinder head gasket set (1.45 mm)",
  "(Gates) VW TDI Oil Pump Belt (Belt in Oil)" -> "Oil pump drive belt", "(Blueprint) B/Disc (2 In Box)" -> "Brake discs (pair)".
- prices_include_vat: false when line amounts are before VAT and VAT is added at the bottom (Network Auto); true for retail receipts (eBay).
- vat_amount and total_amount: the VAT and the grand total including VAT, as printed.
- is_credit: true for a credit note or refund. is_invoice: false if the document isn't a parts invoice, receipt or credit note at all.
Never invent lines or amounts that aren't printed.`;

export async function extractInvoice(env: Env, pdfBase64: string): Promise<Extracted | null> {
  const res = await structured(env, {
    task: "invoices",
    system: SYSTEM,
    prompt: "Read this document and return its contents.",
    schema: Extracted,
    jsonSchema: EXTRACT_SCHEMA,
    effort: "low",
    maxTokens: 8000,
    pdfs: [pdfBase64],
  });
  return res?.data ?? null;
}

// ---------- pure helpers ----------

/** Candidate registrations from what the supplier printed, longest first: "Y B62NNR - INTA" -> YB62NNR, YB62NN, ... */
export function regCandidates(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const first = raw.toUpperCase().split(/\s[-–]\s|\s{2,}|\/|,/)[0];
  const compact = first.replace(/[^A-Z0-9]/g, "");
  const out: string[] = [];
  for (let n = Math.min(8, compact.length); n >= 4; n--) out.push(compact.slice(0, n));
  return out;
}

export interface CostLine { index: number; description: string; customer_description: string; part_number: string | null; qty: number; cost_total_pence: number; backordered: boolean }

/** Each line's cost to us including VAT, in pence. Net lines get 20% VAT added. */
export function costLines(x: Extracted): CostLine[] {
  const vat = x.prices_include_vat ? 1 : 1.2;
  const sign = x.is_credit ? -1 : 1;
  return x.lines.map((l, index) => ({
    index, description: l.description, customer_description: l.customer_description, part_number: l.part_number,
    qty: l.qty > 0 ? l.qty : 1, backordered: l.backordered,
    cost_total_pence: sign * Math.round(Math.abs(l.line_amount) * vat * 100),
  }));
}

/** True when the lines add up to the printed total (within a penny or two of rounding per line). */
export function totalsAgree(x: Extracted): boolean {
  if (x.total_amount == null) return true;
  const sum = costLines(x).reduce((n, l) => n + l.cost_total_pence, 0);
  const printed = Math.round(Math.abs(x.total_amount) * 100) * (x.is_credit ? -1 : 1);
  return Math.abs(sum - printed) <= Math.max(2, x.lines.length);
}

/** Price per unit with markup, from a total cost for qty units. */
export const unitPrice = (costTotalPence: number, qty: number, markupPct: number) => Math.round((costTotalPence / (qty || 1)) * (1 + markupPct / 100));
