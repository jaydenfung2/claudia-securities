import { describe, expect, it } from "vitest";
import {
  alignSeriesByDate,
  atmStraddleImpliedMove,
  classifyVolRegime,
  computeAvgEarningsMove,
  logReturns,
  parseCboeAtmStats,
  parseYahooSeries,
  percentileRank,
  realisedVol,
  realisedVolSnapshot,
  volTargetMultiplier,
  vrpSpread,
} from "../volMath";

describe("volMath", () => {
  describe("logReturns & realisedVol", () => {
    it("computes log returns and skips non-positive prices", () => {
      const rets = logReturns([100, 110, 0, 121]);
      expect(rets.length).toBe(1);
      expect(rets[0]).toBeCloseTo(Math.log(1.1), 8);
    });

    it("returns 0 realised vol for a constant price series", () => {
      const closes = Array.from({ length: 260 }, () => 100);
      const snap = realisedVolSnapshot(closes);
      expect(snap.rv20).toBe(0);
      expect(snap.rv60).toBe(0);
      expect(snap.rv252).toBe(0);
    });

    it("returns null when insufficient data for requested window", () => {
      const closes = Array.from({ length: 20 }, (_, i) => 100 + i);
      expect(realisedVol(closes, 20)).toBeNull();
      expect(realisedVol(closes, 60)).toBeNull();
      expect(realisedVol(closes, 252)).toBeNull();
    });

    it("matches exact annualised sample std dev for alternating log returns", () => {
      // Alternate +1% and -1% log return each day: sample variance ~= 0.0001 * (20/19).
      const step = 0.01;
      const closes = [100];
      for (let i = 0; i < 20; i++) {
        closes.push(closes[i]! * Math.exp(i % 2 === 0 ? step : -step));
      }
      const expected = Math.sqrt((20 * step * step) / 19) * Math.sqrt(252);
      expect(realisedVol(closes, 20)).toBeCloseTo(expected, 6);
    });
  });

  describe("percentileRank", () => {
    it("computes empirical percentile rank in [0, 100]", () => {
      const series = [10, 20, 30, 40, 50];
      expect(percentileRank(series, 5)).toBe(0);
      expect(percentileRank(series, 10)).toBe(20);
      expect(percentileRank(series, 30)).toBe(60);
      expect(percentileRank(series, 50)).toBe(100);
      expect(percentileRank(series, 100)).toBe(100);
    });

    it("handles empty or non-finite inputs", () => {
      expect(percentileRank([], 15)).toBeNull();
      expect(percentileRank([10, Number.NaN, 20], 15)).toBe(50);
      expect(percentileRank([10, 20], Number.NaN)).toBeNull();
    });
  });

  describe("classifyVolRegime", () => {
    it("classifies < 0.90 as Contango / Calm", () => {
      const res = classifyVolRegime(15, 20);
      expect(res?.ratio).toBeCloseTo(0.75, 6);
      expect(res?.regime).toBe("contango");
      expect(res?.label).toBe("Contango / Calm");
    });

    it("classifies 0.90 to 1.00 inclusive as Normal", () => {
      const low = classifyVolRegime(18, 20);
      expect(low?.ratio).toBeCloseTo(0.9, 6);
      expect(low?.regime).toBe("normal");
      expect(low?.label).toBe("Normal");

      const high = classifyVolRegime(20, 20);
      expect(high?.ratio).toBeCloseTo(1.0, 6);
      expect(high?.regime).toBe("normal");
    });

    it("classifies > 1.00 as Backwardation / Stress", () => {
      const res = classifyVolRegime(25, 20);
      expect(res?.ratio).toBeCloseTo(1.25, 6);
      expect(res?.regime).toBe("backwardation");
      expect(res?.label).toBe("Backwardation / Stress");
    });

    it("returns null on invalid inputs", () => {
      expect(classifyVolRegime(0, 20)).toBeNull();
      expect(classifyVolRegime(15, 0)).toBeNull();
      expect(classifyVolRegime(-5, 20)).toBeNull();
    });
  });

  describe("volTargetMultiplier", () => {
    it("scales targetVol / currentVol and caps at maxLev", () => {
      expect(volTargetMultiplier(12, 24, 2.0)).toBeCloseTo(0.5, 6);
      expect(volTargetMultiplier(12, 12, 2.0)).toBeCloseTo(1.0, 6);
      expect(volTargetMultiplier(24, 8, 2.0)).toBeCloseTo(2.0, 6);
      expect(volTargetMultiplier(24, 8, 1.5)).toBeCloseTo(1.5, 6);
    });

    it("returns null for non-positive currentVol or negative targetVol", () => {
      expect(volTargetMultiplier(12, 0, 2)).toBeNull();
      expect(volTargetMultiplier(-1, 15, 2)).toBeNull();
      expect(volTargetMultiplier(12, 15, 0)).toBeNull();
    });
  });

  describe("vrpSpread & atmStraddleImpliedMove", () => {
    it("computes IV - RV spread", () => {
      expect(vrpSpread(0.28, 0.2)).toBeCloseTo(0.08, 6);
      expect(vrpSpread(0.15, 0.22)).toBeCloseTo(-0.07, 6);
      expect(vrpSpread(null, 0.2)).toBeNull();
    });

    it("computes straddlePrice / spot", () => {
      expect(atmStraddleImpliedMove(10, 200)).toBeCloseTo(0.05, 6);
      expect(atmStraddleImpliedMove(0, 200)).toBe(0);
      expect(atmStraddleImpliedMove(10, 0)).toBeNull();
      expect(atmStraddleImpliedMove(-1, 200)).toBeNull();
    });
  });

  describe("parsers and helpers", () => {
    it("parses Yahoo chart payloads and aligns by date", () => {
      const a = parseYahooSeries({
        chart: {
          result: [
            {
              timestamp: [1735689600, 1735776000],
              indicators: { quote: [{ close: [15.5, 16.0] }] },
            },
          ],
        },
      });
      const b = parseYahooSeries({
        chart: {
          result: [
            {
              timestamp: [1735776000, 1735862400],
              indicators: { quote: [{ close: [18.0, 19.0] }] },
            },
          ],
        },
      });
      const aligned = alignSeriesByDate(a, b);
      expect(aligned.dates).toEqual(["2025-01-02"]);
      expect(aligned.a).toEqual([16.0]);
      expect(aligned.b).toEqual([18.0]);
    });

    it("parses Cboe delayed options JSON for ATM IV and straddle move", () => {
      const nowMs = Date.parse("2026-01-01T12:00:00Z");
      const stats = parseCboeAtmStats(
        "AAPL",
        {
          timestamp: "2026-01-01 16:00:00",
          data: {
            current_price: 200,
            options: [
              { option: "AAPL260116C00200000", bid: 4.8, ask: 5.2, iv: 0.28 },
              { option: "AAPL260116P00200000", bid: 4.9, ask: 5.1, iv: 0.32 },
              { option: "AAPL260116C00210000", bid: 1.0, ask: 1.2, iv: 0.25 },
            ],
          },
        },
        nowMs,
      );
      expect(stats).not.toBeNull();
      expect(stats!.atmStrike).toBe(200);
      expect(stats!.atmIv).toBeCloseTo(0.3, 6);
      expect(stats!.straddlePrice).toBeCloseTo(10, 6);
      expect(stats!.impliedMove).toBeCloseTo(0.05, 6);
    });

    it("computes historical average absolute earnings move", () => {
      const closes = [
        { date: "2025-01-01", close: 100 },
        { date: "2025-01-02", close: 106 },
        { date: "2025-01-03", close: 105 },
        { date: "2025-04-01", close: 100 },
        { date: "2025-04-02", close: 96 },
      ];
      const res = computeAvgEarningsMove(closes, ["2025-01-02", "2025-04-02"]);
      expect(res.count).toBe(2);
      expect(res.avgAbsMove).toBeCloseTo(0.05, 6);
    });
  });
});
