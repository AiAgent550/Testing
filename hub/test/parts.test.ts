import { describe, expect, it } from "vitest";
import { costLines, regCandidates, totalsAgree, unitPrice, type Extracted } from "../src/modules/parts/extract";

const base: Extracted = {
  is_invoice: true, supplier: "Network Auto", supplier_ref: "DAS1269840", doc_date: "2026-11-16", reg_raw: "Y B62NNR", vehicle_desc: null,
  is_credit: false, prices_include_vat: false, vat_amount: 12.93, total_amount: 77.57,
  lines: [
    { part_number: "F108261", description: "(Febi) Coolant Flange", customer_description: "Coolant flange", qty: 1, line_amount: 13.8, backordered: false },
    { part_number: "LM8374", description: "(LM) (300ml) Engine Flush Plus", customer_description: "Engine flush", qty: 1, line_amount: 6.35, backordered: false },
    { part_number: "BOSF026407123", description: "(Bosch) Oil Filter", customer_description: "Oil filter", qty: 1, line_amount: 9.38, backordered: false },
    { part_number: "BOSF026402824", description: "(Bosch) Fuel Filter", customer_description: "Fuel filter", qty: 1, line_amount: 21.56, backordered: false },
    { part_number: "BOSF026400374", description: "(Bosch) Air Filter", customer_description: "Air filter", qty: 1, line_amount: 13.55, backordered: false },
    { part_number: "EL575.051", description: "(Elring) H/Gasket", customer_description: "Cylinder head gasket set", qty: 1, line_amount: 0, backordered: true },
  ],
};

describe("supplier invoice helpers", () => {
  it("reads the registration out of whatever the supplier printed", () => {
    expect(regCandidates("Y B62NNR - INTA")[0]).toBe("YB62NNR");
    expect(regCandidates("A V54M CC - 308")[0]).toBe("AV54MCC");
    expect(regCandidates("HW65KBU")).toEqual(["HW65KBU", "HW65KB", "HW65K", "HW65"]);
    expect(regCandidates("FE20USY")[0]).toBe("FE20USY");
    expect(regCandidates(null)).toEqual([]);
  });
  it("adds VAT to net lines and checks them against the printed total", () => {
    const lines = costLines(base);
    expect(lines.map(l => l.cost_total_pence)).toEqual([1656, 762, 1126, 2587, 1626, 0]);
    expect(lines[5].backordered).toBe(true);
    expect(totalsAgree(base)).toBe(true);
    expect(totalsAgree({ ...base, total_amount: 90 })).toBe(false);
  });
  it("keeps retail prices as they are, and makes credit notes negative", () => {
    const ebay = { ...base, prices_include_vat: true, total_amount: 16.06, lines: [{ ...base.lines[0], line_amount: 16.06 }] };
    expect(costLines(ebay)[0].cost_total_pence).toBe(1606);
    const credit = { ...base, is_credit: true, total_amount: 98.11, lines: [{ ...base.lines[0], line_amount: 81.76 }] };
    expect(costLines(credit)[0].cost_total_pence).toBe(-9811);
    expect(totalsAgree(credit)).toBe(true);
  });
  it("prices a unit with the markup", () => {
    expect(unitPrice(16256, 1, 12)).toBe(18207);
    expect(unitPrice(806, 4, 12)).toBe(226);
  });
});
