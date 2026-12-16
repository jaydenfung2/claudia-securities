import { describe, expect, it } from "vitest";
import type { FundamentalsResponse } from "@shared/api";
import { computeCompMetrics, fmtBillions, mean, median } from "../compMath";

describe("COMP valuation math", () => {
  it("computes EV, multiples, margins, growth and aggregates accurately", () => {
    const fa: FundamentalsResponse = {
      listingId: "XNAS:TEST",
      cik: "0000000001",
      entityName: "Test Corp",
      currency: "USD",
      taxonomy: "us-gaap",
      tags: {},
      builtAt: "2026-12-01T00:00:00Z",
      latestFiling: null,
      sharesOutstanding: { value: 100, asOf: "2026-09-30" },
      annual: [
        { label: "FY24", fiscalYear: 2024, fiscalQuarter: null, start: "2024-01-01", end: "2024-12-31", form: "10-K", filed: "2025-02-01", values: { revenue: 1000, grossProfit: 600, operatingIncome: 250, netIncome: 200, operatingCashFlow: 260, capex: 60, cash: 300, longTermDebt: 500, equity: 800 } },
        { label: "FY25", fiscalYear: 2025, fiscalQuarter: null, start: "2025-01-01", end: "2025-12-31", form: "10-K", filed: "2026-02-01", values: { revenue: 1200, grossProfit: 780, operatingIncome: 360, netIncome: 300, operatingCashFlow: 400, capex: 100, cash: 400, longTermDebt: 600, equity: 1000 } },
      ],
      quarterly: [],
      stale: false,
      reason: null,
    };
    const m = computeCompMetrics("TEST", "Test Corp", fa, 30);
    expect(m.marketCap).toBeCloseTo(3000);
    expect(m.ev).toBeCloseTo(3200);
    expect(m.pe).toBeCloseTo(10);
    expect(m.evSales).toBeCloseTo(3200 / 1200);
    expect(m.evEbit).toBeCloseTo(3200 / 360);
    expect(m.pb).toBeCloseTo(3);
    expect(m.fcfYield).toBeCloseTo(300 / 3000);
    expect(m.grossMargin).toBeCloseTo(780 / 1200);
    expect(m.revGrowth).toBeCloseTo(0.2);

    expect(median([10, 20, 30, 40])).toBeCloseTo(25);
    expect(mean([10, null, 30])).toBeCloseTo(20);
    expect(fmtBillions(2_500_000_000_000)).toBe("$2.50T");
  });
});
