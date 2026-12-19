import { describe, expect, it } from "vitest";
import {
  computeNavReturns,
  previewSplitImpact,
  projectDividendSchedule,
  type CorporateActionDto,
} from "../corpMath";

function makeAction(overrides: Partial<CorporateActionDto>): CorporateActionDto {
  return {
    actionId: "ca_1",
    securityId: "sec_1",
    symbol: "AAPL",
    exchange: "XNAS",
    name: "Apple Inc.",
    currency: "USD",
    type: "dividend",
    effectiveDate: "2026-03-15",
    ratioOrAmount: "0.25",
    createdBy: "JF",
    createdAt: "2026-03-01T10:00:00Z",
    version: 1,
    ...overrides,
  };
}

describe("previewSplitImpact", () => {
  it("computes forward split quantity and adjusted average cost with zero notional delta", () => {
    const res = previewSplitImpact(10, 400, 4);
    expect(res.newQuantity).toBe(40);
    expect(res.newAvgCost).toBe(100);
    expect(res.notionalDelta).toBe(0);
  });

  it("computes reverse split cleanly", () => {
    const res = previewSplitImpact(100, 2.5, 0.25);
    expect(res.newQuantity).toBe(25);
    expect(res.newAvgCost).toBe(10);
    expect(res.notionalDelta).toBe(0);
  });

  it("guards non-positive or non-finite ratios", () => {
    expect(previewSplitImpact(10, 50, 0)).toEqual({ newQuantity: 10, newAvgCost: 50, notionalDelta: 0 });
    expect(previewSplitImpact(10, 50, -2)).toEqual({ newQuantity: 10, newAvgCost: 50, notionalDelta: 0 });
    expect(previewSplitImpact(10, 50, Number.NaN)).toEqual({ newQuantity: 10, newAvgCost: 50, notionalDelta: 0 });
  });

  it("snaps floating-point dust to zero notional delta", () => {
    const res = previewSplitImpact(3, 100, 3);
    expect(res.newQuantity).toBe(9);
    expect(res.newAvgCost).toBeCloseTo(33.3333333333, 8);
    expect(res.notionalDelta).toBe(0);
  });
});

describe("projectDividendSchedule", () => {
  it("projects held dividend actions, converts GBP/GBX/FX, and aggregates monthly totals", () => {
    const actions: CorporateActionDto[] = [
      makeAction({ actionId: "ca_div_usd", securityId: "sec_aapl", symbol: "AAPL", currency: "USD", effectiveDate: "2026-06-15", ratioOrAmount: "0.5" }),
      makeAction({ actionId: "ca_div_gbx", securityId: "sec_azn", symbol: "AZN", exchange: "XLON", name: "AstraZeneca", currency: "GBX", effectiveDate: "2026-03-20", ratioOrAmount: "150" }),
      makeAction({ actionId: "ca_div_gbp", securityId: "sec_hsba", symbol: "HSBA", exchange: "XLON", name: "HSBC", currency: "GBP", effectiveDate: "2026-03-10", ratioOrAmount: "0.2" }),
      makeAction({ actionId: "ca_split", securityId: "sec_aapl", symbol: "AAPL", type: "split", effectiveDate: "2026-04-01", ratioOrAmount: "4" }),
      makeAction({ actionId: "ca_unheld", securityId: "sec_none", symbol: "MSFT", currency: "USD", effectiveDate: "2026-03-01", ratioOrAmount: "0.75" }),
      makeAction({ actionId: "ca_zero", securityId: "sec_zero", symbol: "NVDA", currency: "USD", effectiveDate: "2026-03-05", ratioOrAmount: "0.1" }),
      makeAction({ actionId: "ca_unknown_fx", securityId: "sec_eur", symbol: "ASML", exchange: "XAMS", currency: "EUR", effectiveDate: "2026-06-20", ratioOrAmount: "2" }),
    ];

    const positions = {
      sec_aapl: { quantity: "100" },
      sec_azn: { quantity: "20" },
      sec_hsba: { quantity: "50" },
      sec_zero: { quantity: "0" },
      sec_eur: { quantity: "10" },
    };

    const schedule = projectDividendSchedule(actions, positions, { USD: 0.8 });

    expect(schedule.rows.map((r) => r.actionId)).toEqual([
      "ca_div_gbp",
      "ca_div_gbx",
      "ca_div_usd",
      "ca_unknown_fx",
    ]);

    expect(schedule.rows[0]?.amountGbp).toBeCloseTo(10, 8);
    expect(schedule.rows[1]?.amountGbp).toBeCloseTo(30, 8);
    expect(schedule.rows[2]?.amountGbp).toBeCloseTo(40, 8);
    expect(schedule.rows[3]?.fxRate).toBeNull();
    expect(schedule.rows[3]?.amountGbp).toBeNull();

    expect(schedule.monthlyTotalsGbp).toEqual([
      { month: "2026-03", amountGbp: 40 },
      { month: "2026-06", amountGbp: 40 },
    ]);
    expect(schedule.totalAnnualGbp).toBeCloseTo(80, 8);
  });

  it("returns empty schedule when no dividend actions apply", () => {
    expect(projectDividendSchedule([], {})).toEqual({
      rows: [],
      monthlyTotalsGbp: [],
      totalAnnualGbp: 0,
    });
  });
});

describe("computeNavReturns", () => {
  it("returns empty array for empty input", () => {
    expect(computeNavReturns([])).toEqual([]);
  });

  it("computes cashPct, dayReturnPct and cumReturnPct chronologically and outputs newest-first", () => {
    const entries = [
      { date: "2026-01-03", nav: "1200", cash: "120" },
      { date: "2026-01-02", nav: "1100", cash: "220" },
      { date: "2026-01-01", nav: "1000", cash: "100" },
    ];

    const res = computeNavReturns(entries);
    expect(res.map((r) => r.date)).toEqual(["2026-01-03", "2026-01-02", "2026-01-01"]);

    expect(res[2]).toEqual({
      date: "2026-01-01",
      nav: 1000,
      cash: 100,
      cashPct: 10,
      dayReturnPct: null,
      cumReturnPct: 0,
    });

    expect(res[1]?.cashPct).toBeCloseTo(20, 8);
    expect(res[1]?.dayReturnPct).toBeCloseTo(10, 8);
    expect(res[1]?.cumReturnPct).toBeCloseTo(10, 8);

    expect(res[0]?.cashPct).toBeCloseTo(10, 8);
    expect(res[0]?.dayReturnPct).toBeCloseTo((100 / 1100) * 100, 8);
    expect(res[0]?.cumReturnPct).toBeCloseTo(20, 8);
  });

  it("handles a single entry cleanly", () => {
    const res = computeNavReturns([{ date: "2026-05-01", nav: "5000", cash: "500" }]);
    expect(res).toEqual([
      { date: "2026-05-01", nav: 5000, cash: 500, cashPct: 10, dayReturnPct: null, cumReturnPct: 0 },
    ]);
  });

  it("avoids division by zero when NAV is zero", () => {
    const res = computeNavReturns([
      { date: "2026-01-02", nav: "100", cash: "10" },
      { date: "2026-01-01", nav: "0", cash: "0" },
    ]);
    expect(res[0]?.dayReturnPct).toBeNull();
    expect(res[0]?.cumReturnPct).toBeNull();
    expect(res[1]?.cashPct).toBe(0);
    expect(res[1]?.cumReturnPct).toBeNull();
  });
});
