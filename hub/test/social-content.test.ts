import { describe, expect, it } from "vitest";
import { scrubPlates, SYSTEM, templateDraft } from "../src/modules/social/content";

describe("social content", () => {
  it("removes GB and NI number plates but keeps model and engine names", () => {
    expect(scrubPlates("YF12 XNE in for keys")).toBe(" in for keys");
    expect(scrubPlates("SIG 5537 sorted, LN14FUW too")).not.toMatch(/SIG|LN14/);
    expect(scrubPlates("Mercedes GLC 300 and GLE 350, Golf GTI 245, 2.0 TDI 150")).toBe("Mercedes GLC 300 and GLE 350, Golf GTI 245, 2.0 TDI 150");
    expect(scrubPlates("IC204 cluster, DQ200 DSG")).toBe("IC204 cluster, DQ200 DSG");
  });
  it("keeps the business rules in the prompt", () => {
    for (const s of ["number plates", "prices", "mileage", "DPF, EGR", "hybrid battery", "07734 272203", "British English", "#Shorts"]) expect(SYSTEM).toContain(s);
  });
  it("has a usable post for every platform without AI", () => {
    const d = templateDraft({ car: "2016 BMW 320d", job: "All keys lost", angle: null });
    for (const k of ["tiktok", "instagram", "youtube_title", "youtube", "facebook"] as const) expect(d[k].length).toBeGreaterThan(10);
    expect(d.youtube_title).toContain("#Shorts");
    expect(d.facebook).toContain("07734 272203");
  });
});
