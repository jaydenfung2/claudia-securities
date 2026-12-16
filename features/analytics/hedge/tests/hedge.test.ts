import { describe, expect, it } from "vitest";
import { alignReturns, blackScholes, buildPayoff, dailyReturns, regressReturns } from "../math";

describe("HEDGE quantitative math", () => {
  it("computes OLS beta, correlation and hedged volatility accurately", () => {
    const bench = [0.01, -0.02, 0.015, -0.01, 0.02, -0.015, 0.005, -0.008, 0.012, -0.006];
    const asset = bench.map((b) => b * 1.5);
    const stats = regressReturns(asset, bench);
    expect(stats).not.toBeNull();
    expect(stats!.beta).toBeCloseTo(1.5, 6);
    expect(stats!.corr).toBeCloseTo(1, 6);
    expect(stats!.r2).toBeCloseTo(1, 6);
    expect(stats!.hedgedVol).toBeCloseTo(0, 6);
    expect(stats!.efficiency).toBeCloseTo(1, 6);
  });

  it("aligns daily returns from bars by date", () => {
    const a = dailyReturns([
      { date: "2026-01-01", open: 100, high: 100, low: 100, close: 100, volume: null },
      { date: "2026-01-02", open: 110, high: 110, low: 110, close: 110, volume: null },
      { date: "2026-01-03", open: 121, high: 121, low: 121, close: 121, volume: null },
    ]);
    const b = dailyReturns([
      { date: "2026-01-01", open: 50, high: 50, low: 50, close: 50, volume: null },
      { date: "2026-01-02", open: 52, high: 52, low: 52, close: 52, volume: null },
      { date: "2026-01-03", open: 54, high: 54, low: 54, close: 54, volume: null },
    ]);
    const aligned = alignReturns(a, b, 10);
    expect(aligned.x).toHaveLength(2);
    expect(aligned.x[0]).toBeCloseTo(0.1, 6);
  });

  it("satisfies Black-Scholes put-call parity and collar bounds", () => {
    const S = 100, K = 100, T = 0.5, sigma = 0.3, r = 0.05;
    const call = blackScholes("call", S, K, T, sigma, r);
    const put = blackScholes("put", S, K, T, sigma, r);
    expect(call.price - put.price).toBeCloseTo(S - K * Math.exp(-r * T), 4);
    expect(call.delta - put.delta).toBeCloseTo(1, 4);

    const collar = buildPayoff({
      structure: "collar",
      spot: 100,
      shares: 100,
      putStrike: 90,
      lowerPutStrike: 75,
      callStrike: 115,
      days: 90,
      vol: 0.3,
      rate: 0.045,
    });
    expect(collar.maxLossTotal).not.toBeNull();
    expect(collar.maxGainTotal).not.toBeNull();
    expect(collar.points.length).toBeGreaterThan(20);
  });
});
