import { describe, expect, it } from "vitest";
import { parseFredObservations, parseTreasuryCsv } from "../macroData";

describe("MACRO Treasury & FRED parsers", () => {
  it("parses US Treasury daily yield curve CSV newest first", () => {
    const csv = `Date,"1 Mo","3 Mo","2 Yr","10 Yr","30 Yr"\n12/14/2026,4.35,4.30,4.15,4.40,4.62\n12/15/2026,4.34,4.28,4.12,4.45,4.68\n`;
    const rows = parseTreasuryCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.date).toBe("2026-12-15");
    expect(rows[0]?.rates["2Y"]).toBeCloseTo(4.12);
    expect(rows[0]?.rates["10Y"]).toBeCloseTo(4.45);
  });

  it("computes FRED level and YoY percentage change", () => {
    const lvl = parseFredObservations({ observations: [{ date: "2026-11-01", value: "4.1" }, { date: "2026-10-01", value: "4.2" }] }, false);
    expect(lvl).toEqual({ value: 4.1, prev: 4.2, date: "2026-11-01" });

    const obs = Array.from({ length: 13 }, (_, i) => ({ date: `2026-${12 - i}-01`, value: i === 0 ? "310" : i === 12 ? "300" : "305" }));
    const yoy = parseFredObservations({ observations: obs }, true);
    expect(yoy.value).toBeCloseTo(((310 - 300) / 300) * 100, 4);
  });
});
