// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { SecFact } from "./providers/sec";
import { latestShares, reduceFundamentals, type Candidate } from "./fundamentals";

const f = (start: string | undefined, end: string, val: number, fy: number, fp: string, form: string, filed: string): SecFact => ({
  ...(start ? { start } : {}), end, val, fy, fp, form, filed, accn: `a-${filed}`,
});
const cand = (tag: string, units: Record<string, SecFact[]>, taxonomy = "us-gaap"): Candidate => ({ taxonomy, tag, concept: { units } });

describe("reduceFundamentals", () => {
  it("prefers the tag with the latest coverage and keeps its tag name", () => {
    const old = cand("SalesRevenueNet", { USD: [f("2015-01-01", "2015-12-31", 5, 2015, "FY", "10-K", "2016-02-01")] });
    const cur = cand("Revenues", { USD: [f("2024-01-01", "2024-12-31", 9, 2024, "FY", "10-K", "2025-02-01")] });
    const r = reduceFundamentals({ candidates: { revenue: [old, cur] } });
    expect(r.tags.revenue).toBe("Revenues");
    expect(r.annual.map((p) => p.values.revenue)).toEqual([9]);
  });

  it("derives Q4 as FY minus Q1-Q3 when there is no 9M fact, and never derives weighted shares", () => {
    const shares = cand("WeightedAverageNumberOfDilutedSharesOutstanding", {
      shares: [f("2024-01-01", "2024-12-31", 100, 2024, "FY", "10-K", "2025-02-01"), f("2024-01-01", "2024-03-31", 99, 2024, "Q1", "10-Q", "2024-05-01")],
    });
    const rev = cand("Revenues", {
      USD: [
        f("2024-01-01", "2024-12-31", 100.5, 2024, "FY", "10-K", "2025-02-01"),
        f("2024-01-01", "2024-03-31", 10.1, 2024, "Q1", "10-Q", "2024-05-01"),
        f("2024-04-01", "2024-06-30", 20.2, 2024, "Q2", "10-Q", "2024-08-01"),
        f("2024-07-01", "2024-09-30", 30.3, 2024, "Q3", "10-Q", "2024-11-01"),
      ],
    });
    const r = reduceFundamentals({ candidates: { revenue: [rev], dilutedShares: [shares] } });
    const q4 = r.quarterly[3];
    expect(q4?.label).toBe("Q4 FY2024");
    expect(q4?.values.revenue).toBe(39.9);
    expect(q4?.values.dilutedShares).toBeNull();
    expect(q4?.derived).toEqual(["revenue"]);
  });

  it("picks the USD unit, else the first currency, and per-share units for EPS", () => {
    const a = cand("EarningsPerShareDiluted", { "EUR/shares": [f("2024-01-01", "2024-12-31", 2, 2024, "FY", "10-K", "2025-02-01")], "USD/shares": [f("2024-01-01", "2024-12-31", 2.5, 2024, "FY", "10-K", "2025-02-01")] });
    const r = reduceFundamentals({ candidates: { epsDiluted: [a] } });
    expect(r.currency).toBe("USD");
    expect(r.annual[0]?.values.epsDiluted).toBe(2.5);
    const eur = reduceFundamentals({ candidates: { epsDiluted: [cand("X", { "EUR/shares": a.concept.units?.["EUR/shares"] ?? [] })] } });
    expect(eur.currency).toBe("EUR");
  });

  it("keeps the last 10 years and 12 quarters, newest last, and ignores durations outside the windows", () => {
    const facts: SecFact[] = [];
    for (let y = 2010; y <= 2024; y++) facts.push(f(`${y}-01-01`, `${y}-12-31`, y, y, "FY", "10-K", `${y + 1}-02-01`));
    for (let y = 2020; y <= 2024; y++) {
      for (const [i, [s, e]] of ([["01-01", "03-31"], ["04-01", "06-30"], ["07-01", "09-30"]] as const).entries()) {
        facts.push(f(`${y}-${s}`, `${y}-${e}`, y * 10 + i, y, `Q${i + 1}`, "10-Q", `${y}-12-01`));
      }
    }
    facts.push(f("2024-01-01", "2024-06-30", 1, 2024, "Q2", "10-Q", "2024-08-01")); // 6-month, ignored
    const r = reduceFundamentals({ candidates: { revenue: [cand("Revenues", { USD: facts })] } });
    expect(r.annual).toHaveLength(10);
    expect(r.annual[0]?.label).toBe("FY2015");
    expect(r.annual[9]?.label).toBe("FY2024");
    expect(r.quarterly).toHaveLength(12);
    expect(r.quarterly.at(-1)?.end).toBe("2024-12-31"); // Q4 derived from FY minus Q1-Q3
  });

  it("takes the label from the earliest filing that reports the period", () => {
    const rev = cand("Revenues", {
      USD: [
        f("2022-01-01", "2022-12-31", 1, 2024, "FY", "10-K", "2025-02-01"),
        f("2022-01-01", "2022-12-31", 2, 2022, "FY", "10-K", "2023-02-01"),
      ],
    });
    const r = reduceFundamentals({ candidates: { revenue: [rev] } });
    expect(r.annual[0]).toMatchObject({ label: "FY2022", fiscalYear: 2022, form: "10-K", filed: "2025-02-01", values: { revenue: 1 } });
  });

  it("returns an empty shape when nothing matched", () => {
    expect(reduceFundamentals({ candidates: {} })).toMatchObject({ annual: [], quarterly: [], currency: null, taxonomy: null, sharesOutstanding: null });
  });
});

describe("latestShares", () => {
  it("takes the latest end date", () => {
    expect(latestShares({ units: { shares: [f(undefined, "2024-01-01", 1, 1, "FY", "10-K", "x"), f(undefined, "2025-01-01", 2, 1, "FY", "10-K", "y")] } })).toEqual({ value: 2, asOf: "2025-01-01" });
    expect(latestShares(null)).toBeNull();
  });
});
