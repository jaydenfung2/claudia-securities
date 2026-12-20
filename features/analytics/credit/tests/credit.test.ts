import { describe, expect, it } from "vitest";
import {
  bondAnalytics,
  computeRatioSeries,
  computeRatioStats,
  priceFromYtm,
  spreadShiftTable,
  ytmFromPrice,
  type BondParams,
} from "../bondMath";
import { computeHorizonStats, parsePolyRateMarkets, parseTreasuryFrontCsv, parseYahooChart } from "../creditData";

describe("bondMath", () => {
  it("prices a par bond exactly at face value when coupon equals YTM", () => {
    for (const frequency of [1, 2, 4] as const) {
      const p = priceFromYtm({ face: 1000, couponRatePct: 6, maturityYears: 10, frequency }, 6);
      expect(Math.abs(p.cleanPrice - 1000)).toBeLessThan(1e-10);
      expect(Math.abs(p.dirtyPrice - 1000)).toBeLessThan(1e-10);
    }
  });

  it("round-trips price -> YTM -> price within 1e-8 across diverse bonds", () => {
    const cases: Array<{ params: BondParams; ytmPct: number }> = [
      { params: { face: 100, couponRatePct: 5, maturityYears: 10, frequency: 2 }, ytmPct: 5.25 },
      { params: { face: 100, couponRatePct: 8, maturityYears: 30, frequency: 2 }, ytmPct: 3.1 },
      { params: { face: 1000, couponRatePct: 2.5, maturityYears: 5, frequency: 1 }, ytmPct: 7.8 },
      { params: { face: 100, couponRatePct: 4, maturityYears: 7, frequency: 4 }, ytmPct: 12.5 },
      { params: { face: 100, couponRatePct: 0, maturityYears: 10, frequency: 2 }, ytmPct: 4.5 },
      // Extreme yield pushing Newton into wide bracket / bisection fallback
      { params: { face: 100, couponRatePct: 1, maturityYears: 20, frequency: 2 }, ytmPct: 42.0 },
      // Negative yield environment
      { params: { face: 100, couponRatePct: 2, maturityYears: 3, frequency: 1 }, ytmPct: -0.75 },
      // Clean/dirty price with accrued interest
      { params: { face: 100, couponRatePct: 6, maturityYears: 4.5, frequency: 2, accruedInterest: 1.25 }, ytmPct: 4.8 },
    ];

    for (const c of cases) {
      const target = priceFromYtm(c.params, c.ytmPct).cleanPrice;
      const solvedYtm = ytmFromPrice(c.params, target);
      const repriced = priceFromYtm(c.params, solvedYtm).cleanPrice;
      expect(Math.abs(repriced - target)).toBeLessThan(1e-8);
      expect(Math.abs(solvedYtm - c.ytmPct)).toBeLessThan(1e-7);
    }
  });

  it("computes exact zero-coupon Macaulay and Modified duration", () => {
    const a = bondAnalytics({ face: 100, couponRatePct: 0, maturityYears: 10, frequency: 2 }, 5);
    expect(Math.abs(a.macaulayDuration - 10)).toBeLessThan(1e-10);
    expect(Math.abs(a.modifiedDuration - 10 / 1.025)).toBeLessThan(1e-10);
    expect(a.currentYieldPct).toBe(0);
    expect(a.convexity).toBeGreaterThan(95);
  });

  it("computes positive DV01 matching finite difference to high precision", () => {
    const a = bondAnalytics({ face: 1000, couponRatePct: 5.5, maturityYears: 12, frequency: 2 }, 4.9);
    expect(a.dv01Per100).toBeGreaterThan(0);
    expect(Math.abs(a.dv01Per100 - a.dv01FinitePer100)).toBeLessThan(1e-6);
    // Higher yield reduces price -> shift +100bp P&L is negative, -100bp P&L is positive.
    const shifts = spreadShiftTable({ face: 100, couponRatePct: 5, maturityYears: 10, frequency: 2 }, 5);
    const down = shifts.find((s) => s.shiftBps === -100)!;
    const up = shifts.find((s) => s.shiftBps === 100)!;
    expect(shifts.map((s) => s.shiftBps)).toEqual([-100, -50, -25, 25, 50, 100]);
    expect(down.exactPnl).toBeGreaterThan(0);
    expect(up.exactPnl).toBeLessThan(0);
    // Positive convexity: exact price is always >= duration-only linear tangent.
    for (const s of shifts) {
      expect(s.convError).toBeGreaterThan(0);
    }
  });

  it("aligns credit ratio series by date and calculates z-score and percentile", () => {
    const num = [
      { date: "2026-01-01", close: 80 },
      { date: "2026-01-02", close: 82 },
      { date: "2026-01-03", close: 84 },
      { date: "2026-01-04", close: 90 },
    ];
    const den = [
      { date: "2026-01-01", close: 100 },
      { date: "2026-01-03", close: 105 },
      { date: "2026-01-04", close: 100 },
    ];
    const series = computeRatioSeries(num, den);
    expect(series.map((p) => p.date)).toEqual(["2026-01-01", "2026-01-03", "2026-01-04"]);
    expect(series[0]!.value).toBeCloseTo(0.8, 10);
    expect(series[1]!.value).toBeCloseTo(0.8, 10);
    expect(series[2]!.value).toBeCloseTo(0.9, 10);
    const stats = computeRatioStats(series);
    expect(stats.last).toBeCloseTo(0.9, 10);
    expect(stats.percentile).toBeCloseTo(100, 6);
    expect(stats.zScore!).toBeGreaterThan(1);
  });
});

describe("creditData parsers", () => {
  it("parses Yahoo chart JSON and computes horizon returns", () => {
    const payload = {
      chart: {
        result: [
          {
            meta: { symbol: "HYG", currency: "USD", regularMarketPrice: 80 },
            timestamp: [1735689600, 1735776000, 1735862400],
            indicators: {
              quote: [{ open: [78, 79, 79.5], high: [79, 80, 81], low: [77.5, 78.5, 79], close: [78, 79, 80], volume: [100, 120, 130] }],
            },
          },
        ],
      },
    };
    const parsed = parseYahooChart(payload)!;
    expect(parsed.symbol).toBe("HYG");
    expect(parsed.bars).toHaveLength(3);
    const stats = computeHorizonStats(parsed.bars)!;
    expect(stats.ret1d).toBeCloseTo((80 / 79 - 1) * 100, 6);
  });

  it("parses US Treasury front-end CSV newest-first", () => {
    const csv = [
      '"Date","1 Mo","3 Mo","6 Mo","1 Yr","2 Yr","10 Yr"',
      '"01/02/2026","4.30","4.25","4.20","4.10","4.05","4.55"',
      '"01/05/2026","4.28","4.22","4.18","4.08","4.00","4.50"',
    ].join("\n");
    const rows = parseTreasuryFrontCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.date).toBe("2026-01-05");
    expect(rows[0]!.rates["2Y"]).toBe(4.0);
  });

  it("classifies Polymarket central bank rate markets", () => {
    const future = new Date(Date.now() + 86400_000 * 30).toISOString();
    const events = [
      {
        id: "ev1",
        slug: "fed-decision",
        title: "Fed interest rate decision",
        active: true,
        closed: false,
        archived: false,
        endDate: future,
        markets: [
          {
            id: "m1",
            question: "Will the Fed cut rates by 25 bps?",
            outcomes: JSON.stringify(["Yes", "No"]),
            outcomePrices: JSON.stringify(["0.64", "0.36"]),
            volume24hr: 50000,
            volumeNum: 250000,
            active: true,
            closed: false,
            acceptingOrders: true,
            endDate: future,
          },
        ],
      },
      {
        id: "ev2",
        slug: "ecb-rate",
        title: "ECB rate decision",
        active: true,
        closed: false,
        archived: false,
        endDate: future,
        markets: [
          {
            id: "m2",
            question: "Will the ECB hold interest rates?",
            outcomes: JSON.stringify(["Yes", "No"]),
            outcomePrices: JSON.stringify(["0.72", "0.28"]),
            volumeNum: 80000,
            active: true,
            closed: false,
            acceptingOrders: true,
            endDate: future,
          },
        ],
      },
    ];
    const parsed = parsePolyRateMarkets(events);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]!.centralBank).toBe("Fed");
    expect(parsed[0]!.yesProbPct).toBeCloseTo(64, 6);
    expect(parsed[1]!.centralBank).toBe("ECB");
    expect(parsed[1]!.yesProbPct).toBeCloseTo(72, 6);
  });
});
