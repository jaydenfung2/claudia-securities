import { describe, expect, it } from "vitest";
import {
  computeAnnualizedVolatility,
  computePctFrom52wHigh,
  computeReturnPct,
  computeRsi14,
  evaluateRule,
  filterEquities,
  rankByFactors,
} from "../eqsEngine";
import type { EquityFactorRow, FactorWeights, ScreenRule } from "../types";

function makeRow(overrides: Partial<EquityFactorRow> & { symbol: string }): EquityFactorRow {
  return {
    name: overrides.symbol,
    exchange: "XNAS",
    listingId: `XNAS:${overrides.symbol}`,
    securityId: null,
    currency: "USD",
    source: "preset",
    price: 100,
    marketCap: 1e10,
    ev: 1e10,
    pe: null,
    evSales: null,
    evEbit: null,
    pb: null,
    fcfYield: null,
    grossMargin: null,
    opMargin: null,
    fcfMargin: null,
    roe: null,
    netDebtToEbit: null,
    revGrowth: null,
    epsGrowth: null,
    return1m: null,
    return3m: null,
    return6m: null,
    return1y: null,
    pctFrom52wHigh: null,
    rsi14: null,
    volatility: null,
    ...overrides,
  };
}

function makeBars(closes: number[], startDate = "2025-01-01"): { date: string; close: number }[] {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  return closes.map((close, i) => ({
    date: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
    close,
  }));
}

describe("EQS engine — evaluateRule", () => {
  it("supports gt, gte, lt, lte, and inclusive between", () => {
    expect(evaluateRule(20, { field: "pe", op: "gt", value: 15 })).toBe(true);
    expect(evaluateRule(15, { field: "pe", op: "gt", value: 15 })).toBe(false);
    expect(evaluateRule(15, { field: "pe", op: "gte", value: 15 })).toBe(true);
    expect(evaluateRule(14.9, { field: "pe", op: "gte", value: 15 })).toBe(false);

    expect(evaluateRule(10, { field: "pe", op: "lt", value: 15 })).toBe(true);
    expect(evaluateRule(15, { field: "pe", op: "lt", value: 15 })).toBe(false);
    expect(evaluateRule(15, { field: "pe", op: "lte", value: 15 })).toBe(true);
    expect(evaluateRule(15.1, { field: "pe", op: "lte", value: 15 })).toBe(false);

    expect(evaluateRule(20, { field: "pe", op: "between", value: 15, valueTo: 25 })).toBe(true);
    expect(evaluateRule(15, { field: "pe", op: "between", value: 15, valueTo: 25 })).toBe(true);
    expect(evaluateRule(25, { field: "pe", op: "between", value: 15, valueTo: 25 })).toBe(true);
    expect(evaluateRule(20, { field: "pe", op: "between", value: 25, valueTo: 15 })).toBe(true);
    expect(evaluateRule(26, { field: "pe", op: "between", value: 15, valueTo: 25 })).toBe(false);
  });

  it("rejects null, NaN, and incomplete between rules", () => {
    expect(evaluateRule(null, { field: "pe", op: "lt", value: 30 })).toBe(false);
    expect(evaluateRule(NaN, { field: "pe", op: "gt", value: 0 })).toBe(false);
    expect(evaluateRule(10, { field: "pe", op: "gt", value: NaN })).toBe(false);
    expect(evaluateRule(10, { field: "pe", op: "between", value: 5 })).toBe(false);
  });
});

describe("EQS engine — filterEquities", () => {
  const universe: EquityFactorRow[] = [
    makeRow({ symbol: "AAA", pe: 12, grossMargin: 0.65, revGrowth: 0.18 }),
    makeRow({ symbol: "BBB", pe: 35, grossMargin: 0.72, revGrowth: 0.4 }),
    makeRow({ symbol: "CCC", pe: 18, grossMargin: 0.3, revGrowth: 0.05 }),
    makeRow({ symbol: "DDD", pe: null, grossMargin: 0.6, revGrowth: 0.25 }),
  ];

  it("returns all rows when rules are empty", () => {
    expect(filterEquities(universe, []).map((r) => r.symbol)).toEqual(["AAA", "BBB", "CCC", "DDD"]);
  });

  it("applies multiple rules with AND semantics and excludes nulls", () => {
    const rules: ScreenRule[] = [
      { field: "pe", op: "lte", value: 20 },
      { field: "grossMargin", op: "gte", value: 0.5 },
    ];
    expect(filterEquities(universe, rules).map((r) => r.symbol)).toEqual(["AAA"]);
  });
});

describe("EQS engine — market series calculations", () => {
  it("computes return over lookbackDays accurately and handles unsorted bars", () => {
    const bars = makeBars([100, 105, 110, 120]);
    expect(computeReturnPct(bars, 3)).toBeCloseTo(0.2);
    expect(computeReturnPct(bars, 1)).toBeCloseTo((120 - 110) / 110);
    expect(computeReturnPct([...bars].reverse(), 3)).toBeCloseTo(0.2);
    expect(computeReturnPct(bars, 4)).toBeNull();
    expect(computeReturnPct(bars, 0)).toBeNull();
  });

  it("computes pct from trailing 252-bar high and ignores older peaks", () => {
    const atHigh = makeBars([80, 90, 100]);
    expect(computePctFrom52wHigh(atHigh)).toBeCloseTo(0);

    const below = makeBars([100, 125, 100]);
    expect(computePctFrom52wHigh(below)).toBeCloseTo(-0.2);

    const closes = [500, ...Array.from({ length: 252 }, () => 100)];
    closes[closes.length - 1] = 80;
    expect(computePctFrom52wHigh(makeBars(closes))).toBeCloseTo(-0.2);

    expect(computePctFrom52wHigh([])).toBeNull();
  });

  it("computes Wilder RSI(14) for trending, flat, and mixed series", () => {
    expect(computeRsi14(makeBars(Array.from({ length: 14 }, (_, i) => 100 + i)))).toBeNull();

    const up = makeBars(Array.from({ length: 20 }, (_, i) => 100 + i));
    expect(computeRsi14(up)).toBe(100);

    const down = makeBars(Array.from({ length: 20 }, (_, i) => 120 - i));
    expect(computeRsi14(down)).toBe(0);

    const flat = makeBars(Array.from({ length: 20 }, () => 100));
    expect(computeRsi14(flat)).toBe(50);

    const mixed = makeBars([
      100, 102, 101, 103, 104, 102, 105, 106, 104, 107, 108, 106, 109, 110, 108, 111, 109, 112,
    ]);
    const rsi = computeRsi14(mixed);
    expect(rsi).not.toBeNull();
    expect(rsi!).toBeGreaterThan(50);
    expect(rsi!).toBeLessThan(100);
  });

  it("computes annualised volatility when at least 21 bars exist", () => {
    expect(computeAnnualizedVolatility(makeBars(Array.from({ length: 20 }, () => 100)))).toBeNull();
    const noisy = makeBars(Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? 100 : 102)));
    const vol = computeAnnualizedVolatility(noisy);
    expect(vol).not.toBeNull();
    expect(vol!).toBeGreaterThan(0);
  });
});

describe("EQS engine — rankByFactors", () => {
  const rows: EquityFactorRow[] = [
    makeRow({
      symbol: "VAL",
      pe: 8,
      evSales: 1.5,
      pb: 1.2,
      fcfYield: 0.1,
      grossMargin: 0.35,
      opMargin: 0.12,
      revGrowth: 0.04,
      return3m: 0.02,
      return1y: 0.05,
      volatility: 0.18,
    }),
    makeRow({
      symbol: "GRO",
      pe: 45,
      evSales: 14,
      pb: 12,
      fcfYield: 0.01,
      grossMargin: 0.78,
      opMargin: 0.35,
      revGrowth: 0.5,
      epsGrowth: 0.6,
      return3m: 0.25,
      return1y: 0.85,
      pctFrom52wHigh: -0.02,
      rsi14: 68,
      volatility: 0.48,
    }),
    makeRow({
      symbol: "MID",
      pe: 20,
      evSales: 4.5,
      pb: 4,
      fcfYield: 0.04,
      grossMargin: 0.55,
      opMargin: 0.22,
      revGrowth: 0.15,
      epsGrowth: 0.16,
      return3m: 0.1,
      return1y: 0.22,
      pctFrom52wHigh: -0.08,
      rsi14: 54,
      volatility: 0.26,
    }),
  ];

  it("handles empty and single-row inputs gracefully", () => {
    const w: FactorWeights = { value: 20, quality: 20, growth: 20, momentum: 20, lowVol: 20 };
    expect(rankByFactors([], w)).toEqual([]);

    const single = rankByFactors([rows[0]!], w);
    expect(single).toHaveLength(1);
    expect(single[0]!.rank).toBe(1);
    expect(single[0]!.valueScore).toBe(0);
    expect(single[0]!.compositePercentile).toBe(50);
  });

  it("ranks cheap low-volatility stocks first under Value + LowVol weights", () => {
    const valueHeavy: FactorWeights = { value: 70, quality: 0, growth: 0, momentum: 0, lowVol: 30 };
    const ranked = rankByFactors(rows, valueHeavy);
    expect(ranked.map((r) => r.symbol)).toEqual(["VAL", "MID", "GRO"]);
    expect(ranked[0]!.rank).toBe(1);
    expect(ranked[0]!.valueScore!).toBeGreaterThan(ranked[2]!.valueScore!);
    expect(ranked[0]!.lowVolScore!).toBeGreaterThan(ranked[2]!.lowVolScore!);
    expect(ranked[0]!.compositePercentile!).toBeGreaterThan(ranked[2]!.compositePercentile!);
  });

  it("ranks high-growth high-momentum stocks first under Growth + Momentum weights", () => {
    const momHeavy: FactorWeights = { value: 0, quality: 10, growth: 45, momentum: 45, lowVol: 0 };
    const ranked = rankByFactors(rows, momHeavy);
    expect(ranked.map((r) => r.symbol)).toEqual(["GRO", "MID", "VAL"]);
    expect(ranked[0]!.growthScore!).toBeGreaterThan(ranked[2]!.growthScore!);
    expect(ranked[0]!.momentumScore!).toBeGreaterThan(ranked[2]!.momentumScore!);
  });

  it("keeps rows with missing factor data and assigns null composite when all active weights are zero", () => {
    const sparse = [
      makeRow({ symbol: "HAS", pe: 10 }),
      makeRow({ symbol: "NONE" }),
    ];
    const zeroW: FactorWeights = { value: 0, quality: 0, growth: 0, momentum: 0, lowVol: 0 };
    const outZero = rankByFactors(sparse, zeroW);
    expect(outZero.every((r) => r.compositeScore === null)).toBe(true);

    const outVal = rankByFactors(sparse, { value: 100, quality: 0, growth: 0, momentum: 0, lowVol: 0 });
    expect(outVal.map((r) => r.symbol)).toEqual(["HAS", "NONE"]);
    expect(outVal[1]!.compositeScore).toBeNull();
  });
});
