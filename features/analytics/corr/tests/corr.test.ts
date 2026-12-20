import { describe, expect, it } from "vitest";
import {
  alignReturnSeries,
  averagePairwiseCorrelation,
  computePca,
  correlationDistance,
  detectCorrelationBreaks,
  reorderMatrix,
  rollingAvgPairwiseCorrelation,
  singleLinkageClusterOrder,
} from "../corrMath";

describe("corrMath", () => {
  describe("correlationDistance", () => {
    it("maps correlation [-1, 1] to distance [0, 2]", () => {
      expect(correlationDistance(1)).toBeCloseTo(0, 8);
      expect(correlationDistance(0)).toBeCloseTo(Math.SQRT2, 8);
      expect(correlationDistance(-1)).toBeCloseTo(2, 8);
    });

    it("clamps out-of-range inputs", () => {
      expect(correlationDistance(1.5)).toBe(0);
      expect(correlationDistance(-1.5)).toBeCloseTo(2, 8);
    });
  });

  describe("singleLinkageClusterOrder", () => {
    it("places strongly correlated blocks adjacent even when interleaved", () => {
      // Interleaved indices: {0, 2} correlated (0.95), {1, 3} correlated (0.92), cross = 0.05.
      const corr = [
        [1.0, 0.05, 0.95, 0.05],
        [0.05, 1.0, 0.05, 0.92],
        [0.95, 0.05, 1.0, 0.05],
        [0.05, 0.92, 0.05, 1.0],
      ];
      const order = singleLinkageClusterOrder(corr);
      expect(order).toHaveLength(4);
      expect([...order].sort()).toEqual([0, 1, 2, 3]);

      const pos = (idx: number) => order.indexOf(idx);
      expect(Math.abs(pos(0) - pos(2))).toBe(1);
      expect(Math.abs(pos(1) - pos(3))).toBe(1);

      const reordered = reorderMatrix(corr, order);
      expect(reordered[0]![1]).toBeGreaterThan(0.9);
      expect(reordered[2]![3]).toBeGreaterThan(0.9);
    });

    it("handles empty and single-asset matrices", () => {
      expect(singleLinkageClusterOrder([])).toEqual([]);
      expect(singleLinkageClusterOrder([[1]])).toEqual([0]);
    });
  });

  describe("detectCorrelationBreaks", () => {
    it("flags pairs with |Δr| >= 0.30 and sorts by largest spike descending", () => {
      const symbols = ["A", "B", "C"];
      const len = 100;
      // Deterministic pseudo-random-like orthogonal waves using coprime frequencies.
      const a = Array.from({ length: len }, (_, t) => Math.sin(0.31 * t) + 0.3 * Math.cos(0.73 * t));
      // B is uncorrelated with A in first 70 days, identical in last 30 days (spike up).
      const b = Array.from({ length: len }, (_, t) =>
        t >= 70 ? a[t]! : Math.cos(1.13 * t) - 0.2 * Math.sin(0.57 * t),
      );
      // C is nearly identical to A throughout (stable).
      const c = a.map((v) => v * 1.01);

      const { rows } = detectCorrelationBreaks(symbols, [a, b, c], 30, 100, 0.3);
      expect(rows).toHaveLength(3);
      // First row should be the largest spike (A/B or B/C).
      expect(rows[0]!.isSpike).toBe(true);
      expect(rows[0]!.absDelta).toBeGreaterThanOrEqual(0.3);
      expect(rows[0]!.direction).toBe("converging");
      // Sorted descending by absDelta.
      expect(rows[0]!.absDelta).toBeGreaterThanOrEqual(rows[1]!.absDelta);
      expect(rows[1]!.absDelta).toBeGreaterThanOrEqual(rows[2]!.absDelta);
      // A/C should remain stable.
      const ac = rows.find((r) => r.assetA === "A" && r.assetB === "C")!;
      expect(ac.isSpike).toBe(false);
      expect(ac.direction).toBe("stable");
    });
  });

  describe("computePca", () => {
    it("satisfies trace = N and variance % summing to 100%", () => {
      const symbols = ["SPY", "QQQ", "TLT", "GLD"];
      const corr = [
        [1.0, 0.85, -0.25, 0.1],
        [0.85, 1.0, -0.2, 0.05],
        [-0.25, -0.2, 1.0, 0.3],
        [0.1, 0.05, 0.3, 1.0],
      ];
      const pca = computePca(symbols, corr);
      expect(pca.trace).toBeCloseTo(4, 6);
      expect(pca.varianceExplainedPct.reduce((s, v) => s + v, 0)).toBeCloseTo(100, 6);
      expect(pca.cumulativePct.at(-1)).toBeCloseTo(100, 6);
      expect(pca.nEff).toBeGreaterThan(1);
      expect(pca.nEff).toBeLessThan(4);
      expect(pca.loadings).toHaveLength(4);
    });

    it("yields N_eff = 1 for a rank-1 identical correlation matrix", () => {
      const symbols = ["A", "B", "C", "D"];
      const rankOne = [
        [1, 1, 1, 1],
        [1, 1, 1, 1],
        [1, 1, 1, 1],
        [1, 1, 1, 1],
      ];
      const pca = computePca(symbols, rankOne);
      expect(pca.trace).toBeCloseTo(4, 6);
      expect(pca.eigenvalues[0]).toBeCloseTo(4, 6);
      expect(pca.nEff).toBeCloseTo(1, 6);
    });

    it("yields N_eff = N for an identity (orthogonal) correlation matrix", () => {
      const symbols = ["A", "B", "C", "D"];
      const identity = [
        [1, 0, 0, 0],
        [0, 1, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 1],
      ];
      const pca = computePca(symbols, identity);
      expect(pca.trace).toBeCloseTo(4, 6);
      expect(pca.nEff).toBeCloseTo(4, 6);
    });
  });

  describe("alignReturnSeries & rollingAvgPairwiseCorrelation", () => {
    it("aligns common dates and computes rolling average pairwise correlation", () => {
      const dates = Array.from({ length: 40 }, (_, i) => {
        const d = new Date(Date.UTC(2026, 0, 1 + i));
        return d.toISOString().slice(0, 10);
      });
      const sA = dates.map((date, i) => ({ date, close: 100 * Math.exp(0.01 * Math.sin(i * 0.4)) }));
      const sB = dates.map((date, i) => ({ date, close: 50 * Math.exp(0.01 * Math.sin(i * 0.4)) }));
      const aligned = alignReturnSeries({ A: sA, B: sB }, 252, 10);
      expect(aligned.symbols).toEqual(["A", "B"]);
      expect(aligned.dates.length).toBe(39);

      const roll = rollingAvgPairwiseCorrelation(aligned.dates, aligned.returns, 20);
      expect(roll.length).toBe(20);
      expect(roll.at(-1)!.avgCorr).toBeCloseTo(1, 5);
      expect(averagePairwiseCorrelation([[1, 1], [1, 1]])).toBeCloseTo(1, 6);
    });
  });
});
