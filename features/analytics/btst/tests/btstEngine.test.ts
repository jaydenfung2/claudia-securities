import { describe, expect, it } from "vitest";
import { runBacktest } from "../btstEngine";
import type { BacktestConfig, BacktestMode, PricePoint, RebalFreq } from "../types";

function makeDates(count: number, startYear = 2022): string[] {
  const dates: string[] = [];
  const dt = new Date(Date.UTC(startYear, 0, 3));
  while (dates.length < count) {
    const day = dt.getUTCDay();
    if (day !== 0 && day !== 6) {
      dates.push(dt.toISOString().slice(0, 10));
    }
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return dates;
}

function makeSeries(dates: string[], start: number, dailyReturns: (i: number) => number): PricePoint[] {
  const out: PricePoint[] = [];
  let px = start;
  for (let i = 0; i < dates.length; i++) {
    if (i > 0) px *= 1 + dailyReturns(i);
    out.push({ date: dates[i]!, close: Number(px.toFixed(6)) });
  }
  return out;
}

function makeUniverse(days = 400) {
  const dates = makeDates(days);
  const a = makeSeries(dates, 100, (i) => 0.0008 + Math.sin(i / 7) * 0.006);
  const b = makeSeries(dates, 100, (i) => 0.0003 + Math.cos(i / 5) * 0.02);
  const c = makeSeries(dates, 100, (i) => (i < 220 ? 0.0012 : -0.0025));
  const bench = makeSeries(dates, 100, (i) => 0.0005 + Math.cos(i / 5) * 0.01);
  return {
    dates,
    bySymbol: { AAA: a, BBB: b, CCC: c },
    bench,
  };
}

const baseConfig: BacktestConfig = {
  symbols: ["AAA", "BBB", "CCC"],
  benchmark: "SPY",
  mode: "equal_weight",
  freq: "monthly",
  commissionBps: 0,
  slippageBps: 0,
  lookbackDays: 60,
  volWindow: 40,
  maWindow: 50,
  topN: 1,
};

describe("btstEngine", () => {
  it("rebases equity and benchmark curves to 100 and produces non-positive drawdowns", () => {
    const { bySymbol, bench } = makeUniverse(320);
    const res = runBacktest(bySymbol, bench, baseConfig);

    expect(res.equityCurve.length).toBe(320);
    expect(res.benchmarkCurve.length).toBe(320);
    expect(res.drawdownCurve.length).toBe(320);
    expect(res.equityCurve[0]?.value).toBe(100);
    expect(res.benchmarkCurve[0]?.value).toBe(100);
    expect(res.symbolsUsed).toEqual(["AAA", "BBB", "CCC"]);

    const minDd = Math.min(...res.drawdownCurve.map((p) => p.value));
    expect(minDd).toBeLessThanOrEqual(0);
    expect(res.stats.maxDrawdownPct).toBeCloseTo(minDd, 6);
  });

  it("supports all six allocation modes", () => {
    const { bySymbol, bench } = makeUniverse(360);
    const modes: BacktestMode[] = [
      "static_weights",
      "equal_weight",
      "inverse_vol",
      "momentum_top_n",
      "low_beta",
      "ma_trend_filter",
    ];
    for (const mode of modes) {
      const cfg: BacktestConfig = {
        ...baseConfig,
        mode,
        weights: mode === "static_weights" ? { AAA: 0.7, BBB: 0.2, CCC: 0.1 } : undefined,
      };
      const res = runBacktest(bySymbol, bench, cfg);
      expect(res.equityCurve.length).toBe(360);
      expect(Number.isFinite(res.stats.cagrPct)).toBe(true);
      expect(Number.isFinite(res.stats.sharpe)).toBe(true);
      expect(Number.isFinite(res.stats.sortino)).toBe(true);
      expect(Number.isFinite(res.stats.calmar)).toBe(true);
      expect(res.stats.winRatePct).toBeGreaterThanOrEqual(0);
      expect(res.stats.winRatePct).toBeLessThanOrEqual(100);
    }
  });

  it("respects rebalance frequencies and turnover drag", () => {
    const { bySymbol, bench } = makeUniverse(520);
    const freqs: RebalFreq[] = ["monthly", "quarterly", "annual", "none"];
    const counts = freqs.map((freq) => runBacktest(bySymbol, bench, { ...baseConfig, freq }).rebalanceCount);

    expect(counts[0]!).toBeGreaterThan(counts[1]!);
    expect(counts[1]!).toBeGreaterThan(counts[2]!);
    expect(counts[2]!).toBeGreaterThan(counts[3]!);
    expect(counts[3]).toBe(1);

    const zeroCost = runBacktest(bySymbol, bench, { ...baseConfig, mode: "momentum_top_n", freq: "monthly", commissionBps: 0, slippageBps: 0 });
    const highCost = runBacktest(bySymbol, bench, { ...baseConfig, mode: "momentum_top_n", freq: "monthly", commissionBps: 25, slippageBps: 25 });
    expect(highCost.stats.totalReturnPct).toBeLessThan(zeroCost.stats.totalReturnPct);
    expect(highCost.stats.annualizedTurnoverPct).toBeGreaterThan(0);
  });

  it("gives inverse_vol higher weight to the lower-volatility asset", () => {
    const dates = makeDates(160);
    const calm = makeSeries(dates, 100, (i) => (i % 2 === 0 ? 0.001 : -0.0005));
    const wild = makeSeries(dates, 100, (i) => (i % 2 === 0 ? 0.04 : -0.038));
    const res = runBacktest(
      { CALM: calm, WILD: wild },
      calm,
      { ...baseConfig, symbols: ["CALM", "WILD"], mode: "inverse_vol", freq: "monthly", volWindow: 40 },
    );
    expect(res.finalWeights["CALM"]!).toBeGreaterThan(res.finalWeights["WILD"]!);
  });

  it("rotates ma_trend_filter into cash on a sustained downtrend", () => {
    const dates = makeDates(180);
    const upThenDown = makeSeries(dates, 100, (i) => (i < 60 ? 0.005 : -0.005));
    const unhedged = runBacktest(
      { AAA: upThenDown },
      upThenDown,
      { ...baseConfig, symbols: ["AAA"], mode: "equal_weight", freq: "monthly" },
    );
    const trend = runBacktest(
      { AAA: upThenDown },
      upThenDown,
      { ...baseConfig, symbols: ["AAA"], mode: "ma_trend_filter", freq: "monthly", maWindow: 20 },
    );
    expect(trend.stats.maxDrawdownPct).toBeGreaterThan(unhedged.stats.maxDrawdownPct);
  });

  it("builds a monthly returns grid whose compounded YTD matches total return", () => {
    const { bySymbol, bench } = makeUniverse(300);
    const res = runBacktest(bySymbol, bench, baseConfig);
    expect(res.monthlyReturns.length).toBeGreaterThanOrEqual(1);

    let comp = 1;
    for (const row of res.monthlyReturns) {
      expect(row.months.length).toBe(12);
      if (row.ytd !== null) comp *= 1 + row.ytd / 100;
    }
    expect((comp - 1) * 100).toBeCloseTo(res.stats.totalReturnPct, 4);
  });

  it("splits stats 70/30 into inSample and outOfSample", () => {
    const { bySymbol, bench } = makeUniverse(301);
    const res = runBacktest(bySymbol, bench, baseConfig);
    expect(res.inSample.numDays).toBe(210);
    expect(res.outOfSample.numDays).toBe(90);
    expect(res.inSample.numDays + res.outOfSample.numDays).toBe(res.stats.numDays);
    expect(res.inSample.startDate).toBe(res.stats.startDate);
    expect(res.outOfSample.endDate).toBe(res.stats.endDate);
  });

  it("handles empty inputs and missing benchmark gracefully", () => {
    const empty = runBacktest({}, [], baseConfig);
    expect(empty.equityCurve).toEqual([]);
    expect(empty.symbolsUsed).toEqual([]);

    const { bySymbol } = makeUniverse(100);
    const noBench = runBacktest(bySymbol, [], baseConfig);
    expect(noBench.equityCurve.length).toBe(100);
    expect(noBench.benchmarkCurve.length).toBe(100);
    expect(noBench.benchmarkCurve[0]?.value).toBe(100);
  });
});
