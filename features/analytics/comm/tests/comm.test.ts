import type { Bar } from "@shared/api";
import { describe, expect, it } from "vitest";
import {
  aggregatePortfolioCommodityExposure,
  alignRatioSeries,
  computeCommodityBetas,
  computeCommodityStats,
  computeSeriesStats,
  parseYahooChartBars,
  rebaseSeriesTo100,
} from "../commData";

function makeBars(dates: string[], closes: number[]): Bar[] {
  return dates.map((date, i) => {
    const c = closes[i]!;
    return { date, open: c, high: c * 1.01, low: c * 0.99, close: c, volume: 1000 };
  });
}

function makeDateSeq(count: number, start = "2025-01-01"): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T12:00:00Z`);
  while (out.length < count) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

describe("commData parsers & stats", () => {
  it("parses Yahoo chart JSON, skips null bars, and sorts ascending", () => {
    const raw = {
      chart: {
        result: [
          {
            meta: { symbol: "CL=F", currency: "USD", fiftyTwoWeekLow: 60, fiftyTwoWeekHigh: 90 },
            timestamp: [1735862400, 1735689600, 1735776000, 1735948800],
            indicators: {
              quote: [
                {
                  open: [72, 70, 71, null],
                  high: [74, 71, 72, null],
                  low: [71, 69, 70, null],
                  close: [73, 70, 71, null],
                  volume: [10, 20, 30, 0],
                },
              ],
            },
          },
        ],
      },
    };
    const parsed = parseYahooChartBars(raw)!;
    expect(parsed.symbol).toBe("CL=F");
    expect(parsed.bars).toHaveLength(3);
    expect(parsed.bars.map((b) => b.close)).toEqual([70, 71, 73]);
    expect(parsed.bars[0]!.date < parsed.bars[2]!.date).toBe(true);
    expect(parseYahooChartBars({})).toBeNull();
  });

  it("computes multi-horizon returns, annualised vol, and 52W range position", () => {
    const dates = makeDateSeq(260, "2025-01-01");
    const closes = dates.map((_, i) => 100 * Math.pow(1.001, i));
    const bars = makeBars(dates, closes);
    const stats = computeCommodityStats(bars)!;

    expect(stats.ret1d).toBeCloseTo(0.1, 4);
    expect(stats.ret1w).toBeCloseTo((Math.pow(1.001, 5) - 1) * 100, 4);
    expect(stats.ret1m).toBeCloseTo((Math.pow(1.001, 21) - 1) * 100, 4);
    expect(stats.ret3m).toBeCloseTo((Math.pow(1.001, 63) - 1) * 100, 4);
    expect(stats.ret1y).toBeCloseTo((Math.pow(1.001, 252) - 1) * 100, 4);
    expect(stats.retYtd).not.toBeNull();
    // Constant daily return => ~0 vol.
    expect(stats.vol20d).toBeLessThan(1e-6);
    expect(stats.vol60d).toBeLessThan(1e-6);
    // Monotonic rising price sits near top of 52W range.
    expect(stats.week52Pos!).toBeGreaterThan(0.9);
    expect(stats.week52Pos!).toBeLessThanOrEqual(1);
  });

  it("aligns ratio series by common dates and computes z-score & percentile", () => {
    const num = makeBars(["2026-01-01", "2026-01-02", "2026-01-05"], [4, 4.5, 5]);
    const den = makeBars(["2026-01-01", "2026-01-03", "2026-01-05"], [2000, 2100, 2000]);
    const series = alignRatioSeries(num, den, 1000);
    expect(series.map((p) => p.date)).toEqual(["2026-01-01", "2026-01-05"]);
    expect(series[0]!.value).toBeCloseTo(2.0, 10);
    expect(series[1]!.value).toBeCloseTo(2.5, 10);
    const stats = computeSeriesStats(series);
    expect(stats.mean).toBeCloseTo(2.25, 10);
    expect(stats.percentile).toBeCloseTo(100, 6);
  });

  it("rebases multiple series to 100 over the requested window", () => {
    const dates = makeDateSeq(10);
    const barsBySymbol = {
      "CL=F": makeBars(dates, dates.map((_, i) => 50 + i)),
      "GC=F": makeBars(dates, dates.map((_, i) => 2000 + i * 20)),
    };
    const rebased = rebaseSeriesTo100(barsBySymbol, ["CL=F", "GC=F"], "1Y");
    expect(rebased.series["CL=F"]![0]!.y).toBeCloseTo(100, 8);
    expect(rebased.series["GC=F"]![0]!.y).toBeCloseTo(100, 8);
    expect(rebased.series["CL=F"]!.at(-1)!.y).toBeCloseTo((59 / 50) * 100, 6);
  });
});

describe("OLS commodity betas", () => {
  it("recovers true multivariate betas and R² accurately from synthetic daily returns", () => {
    const dates = makeDateSeq(200, "2025-01-01");
    // Deterministic independent pseudo-random returns via LCG.
    let seed = 42;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff - 0.5) * 0.03;
    };

    const rWti = dates.map(() => rand());
    const rGold = dates.map(() => rand());
    const rCopper = dates.map(() => rand());

    const trueWti = 0.85;
    const trueGold = -0.35;
    const trueCopper = 0.55;

    const toPrices = (rets: number[], start: number) => {
      const p = [start];
      for (let i = 1; i < rets.length; i++) p.push(p[i - 1]! * (1 + rets[i]!));
      return p;
    };

    const rAsset = dates.map((_, i) => 0.0002 + trueWti * rWti[i]! + trueGold * rGold[i]! + trueCopper * rCopper[i]!);

    const factorBars = {
      "CL=F": makeBars(dates, toPrices(rWti, 75)),
      "GC=F": makeBars(dates, toPrices(rGold, 2500)),
      "HG=F": makeBars(dates, toPrices(rCopper, 4.2)),
    };
    const assetBars = makeBars(dates, toPrices(rAsset, 100));

    const res = computeCommodityBetas(assetBars, factorBars)!;
    expect(res.n).toBe(199);
    expect(res.r2).toBeGreaterThan(0.999);
    expect(res.factors["CL=F"].beta).toBeCloseTo(trueWti, 6);
    expect(res.factors["GC=F"].beta).toBeCloseTo(trueGold, 6);
    expect(res.factors["HG=F"].beta).toBeCloseTo(trueCopper, 6);

    const agg = aggregatePortfolioCommodityExposure([
      { weightNavPct: 60, beta: res },
      { weightNavPct: 40, beta: null },
    ]);
    expect(agg.coveredWeightPct).toBe(60);
    expect(agg.count).toBe(1);
    expect(agg.weightedWtiBeta).toBeCloseTo(0.6 * trueWti, 6);
    expect(agg.weightedGoldBeta).toBeCloseTo(0.6 * trueGold, 6);
    expect(agg.weightedCopperBeta).toBeCloseTo(0.6 * trueCopper, 6);
  });
});
