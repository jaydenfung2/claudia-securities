import { describe, expect, it } from "vitest";
import {
  blackLitterman,
  buildEfficientFrontier,
  computeDrift,
  optimizeMaxSharpe,
  optimizeMinVariance,
  optimizeRiskParity,
  portfolioReturn,
  portfolioVariance,
  portfolioVolatility,
  projectSimplex,
} from "../rebalMath";
import { buildTaxLots } from "../rebalMath";
import type { TradeInput } from "../types";

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

describe("rebalMath", () => {
  describe("projectSimplex", () => {
    it("projects onto the uncapped and capped simplex", () => {
      const uncapped = projectSimplex([0.8, 0.7, -0.2]);
      expect(sum(uncapped)).toBeCloseTo(1, 8);
      expect(uncapped.every((w) => w >= 0)).toBe(true);

      const capped = projectSimplex([0.9, 0.05, 0.05], 0.5);
      expect(sum(capped)).toBeCloseTo(1, 8);
      expect(capped.every((w) => w >= 0 && w <= 0.5 + 1e-8)).toBe(true);
    });
  });

  describe("computeDrift", () => {
    it("computes current %, target %, drift %, GBP delta, and share delta", () => {
      const holdings = [
        { symbol: "AAPL", currency: "USD", quantity: 10 },
        { symbol: "MSFT", currency: "USD", quantity: 20 },
      ];
      const pricesGbp = { AAPL: 100, MSFT: 100, NVDA: 50 };
      const targets = { AAPL: 50, MSFT: 25, NVDA: 25 };
      // Holdings total: AAPL 1000 (33.33%), MSFT 2000 (66.67%), NVDA 0 (0%) on NAV 3000?
      // Use explicit NAV = 4000 to verify target % scaling cleanly.
      const rows = computeDrift(holdings, targets, 4000, pricesGbp);
      const aapl = rows.find((r) => r.symbol === "AAPL")!;
      const msft = rows.find((r) => r.symbol === "MSFT")!;
      const nvda = rows.find((r) => r.symbol === "NVDA")!;

      expect(aapl.currentPct).toBeCloseTo(25, 6);
      expect(aapl.targetPct).toBe(50);
      expect(aapl.driftPct).toBeCloseTo(-25, 6);
      expect(aapl.deltaGbp).toBeCloseTo(1000, 6);
      expect(aapl.suggestedShares).toBeCloseTo(10, 6);

      expect(msft.currentPct).toBeCloseTo(50, 6);
      expect(msft.targetPct).toBe(25);
      expect(msft.driftPct).toBeCloseTo(25, 6);
      expect(msft.deltaGbp).toBeCloseTo(-1000, 6);
      expect(msft.suggestedShares).toBeCloseTo(-10, 6);

      expect(nvda.currentPct).toBe(0);
      expect(nvda.targetPct).toBe(25);
      expect(nvda.deltaGbp).toBeCloseTo(1000, 6);
      expect(nvda.suggestedShares).toBeCloseTo(20, 6);
    });
  });

  describe("portfolio optimizers", () => {
    const cov = [
      [0.04, 0.01, 0.005],
      [0.01, 0.09, 0.02],
      [0.005, 0.02, 0.01],
    ];
    const mu = [0.10, 0.16, 0.05];

    it("optimizeMinVariance lowers variance below equal weight and respects cap", () => {
      const w = optimizeMinVariance(cov);
      const eq = [1 / 3, 1 / 3, 1 / 3];
      expect(sum(w)).toBeCloseTo(1, 6);
      expect(w.every((x) => x >= -1e-9)).toBe(true);
      expect(portfolioVariance(w, cov)).toBeLessThan(portfolioVariance(eq, cov));
      expect(w[2]!).toBeGreaterThan(w[1]!);

      const capped = optimizeMinVariance(cov, 0.5);
      expect(sum(capped)).toBeCloseTo(1, 6);
      expect(capped.every((x) => x <= 0.5 + 1e-6)).toBe(true);
    });

    it("optimizeMaxSharpe improves Sharpe ratio over equal weight and respects cap", () => {
      const rf = 0.02;
      const w = optimizeMaxSharpe(mu, cov, rf);
      const eq = [1 / 3, 1 / 3, 1 / 3];
      const sOpt = (portfolioReturn(w, mu) - rf) / portfolioVolatility(w, cov);
      const sEq = (portfolioReturn(eq, mu) - rf) / portfolioVolatility(eq, cov);
      expect(sum(w)).toBeCloseTo(1, 6);
      expect(w.every((x) => x >= -1e-9)).toBe(true);
      expect(sOpt).toBeGreaterThan(sEq);

      const capped = optimizeMaxSharpe(mu, cov, rf, 0.45);
      expect(sum(capped)).toBeCloseTo(1, 6);
      expect(capped.every((x) => x <= 0.45 + 1e-6)).toBe(true);
    });

    it("optimizeRiskParity equalizes marginal risk contributions", () => {
      const w = optimizeRiskParity(cov);
      expect(sum(w)).toBeCloseTo(1, 6);
      expect(w.every((x) => x > 0)).toBe(true);

      const portVar = portfolioVariance(w, cov);
      const rcShares = w.map((wi, i) => {
        const marginal = cov[i]!.reduce((acc, c, j) => acc + c * w[j]!, 0);
        return (wi * marginal) / portVar;
      });
      for (const share of rcShares) {
        expect(share).toBeCloseTo(1 / 3, 3);
      }
    });

    it("blackLitterman recovers market weights without views and shifts toward bullish views", () => {
      const mkt = [0.5, 0.3, 0.2];
      const noViews = blackLitterman(mkt, cov, [], 2.5, 0.05);
      expect(sum(noViews)).toBeCloseTo(1, 6);
      noViews.forEach((wi, i) => expect(wi).toBeCloseTo(mkt[i]!, 3));

      const bullish = blackLitterman(
        mkt,
        cov,
        [{ assetIdx: 1, expectedReturn: 0.30, confidence: 0.9 }],
        2.5,
        0.05,
      );
      expect(sum(bullish)).toBeCloseTo(1, 6);
      expect(bullish[1]!).toBeGreaterThan(mkt[1]!);
    });

    it("buildEfficientFrontier produces ordered frontier points from min var to max return", () => {
      const pts = buildEfficientFrontier(mu, cov, 12);
      expect(pts.length).toBe(12);
      for (let i = 1; i < pts.length; i++) {
        expect(pts[i]!.volatility).toBeGreaterThanOrEqual(pts[i - 1]!.volatility - 1e-5);
      }
      const wMin = optimizeMinVariance(cov);
      expect(pts[0]!.volatility).toBeCloseTo(portfolioVolatility(wMin, cov), 3);
      expect(pts[pts.length - 1]!.targetReturn).toBeCloseTo(Math.max(...mu), 4);
      for (const p of pts) {
        expect(sum(p.weights)).toBeCloseTo(1, 4);
        expect(p.weights.every((w) => w >= -1e-6)).toBe(true);
      }
    });
  });

  describe("buildTaxLots", () => {
    const trades: TradeInput[] = [
      { tradeId: "t1", symbol: "AAPL", side: "buy", quantity: 10, price: 100, tradeDate: "2024-01-10" },
      { tradeId: "t2", symbol: "AAPL", side: "buy", quantity: 10, price: 150, tradeDate: "2025-11-01" },
      { tradeId: "t3", symbol: "AAPL", side: "sell", quantity: 10, price: 130, tradeDate: "2025-12-01" },
      // Cancelled trade must be ignored
      { tradeId: "t4", symbol: "AAPL", side: "buy", quantity: 100, price: 50, tradeDate: "2025-12-02", status: "cancelled" },
    ];

    it("distinguishes FIFO, LIFO, and HIFO realised P&L and holding terms", () => {
      const fifo = buildTaxLots(trades, "FIFO", { AAPL: 140 }, "2026-01-01");
      // Sells t1 ($100, held >365d -> long-term gain of +300)
      expect(fifo.realisedSummary.longTerm).toBeCloseTo(300, 6);
      expect(fifo.realisedSummary.shortTerm).toBeCloseTo(0, 6);
      expect(fifo.lots).toHaveLength(1);
      expect(fifo.lots[0]!.tradeId).toBe("t2");
      expect(fifo.lots[0]!.term).toBe("short");
      expect(fifo.lots[0]!.unrealisedPnl).toBeCloseTo(-100, 6);
      expect(fifo.washSales).toHaveLength(0);

      const lifo = buildTaxLots(trades, "LIFO", { AAPL: 140 }, "2026-01-01");
      // Sells t2 ($150, held 30d -> short-term loss of -200)
      expect(lifo.realisedSummary.shortTerm).toBeCloseTo(-200, 6);
      expect(lifo.realisedSummary.longTerm).toBeCloseTo(0, 6);
      expect(lifo.lots).toHaveLength(1);
      expect(lifo.lots[0]!.tradeId).toBe("t1");
      expect(lifo.lots[0]!.term).toBe("long");
      // t2 was bought on 2025-11-01, exactly 30 days before loss sale t3 on 2025-12-01 -> wash sale!
      expect(lifo.washSales).toHaveLength(1);
      expect(lifo.washSales[0]!.symbol).toBe("AAPL");
      expect(lifo.washSales[0]!.lossAmount).toBeCloseTo(200, 6);
      expect(lifo.washSales[0]!.daysApart).toBe(30);

      const hifo = buildTaxLots(
        [
          { tradeId: "h1", symbol: "MSFT", side: "buy", quantity: 5, price: 200, tradeDate: "2025-01-01" },
          { tradeId: "h2", symbol: "MSFT", side: "buy", quantity: 5, price: 300, tradeDate: "2025-02-01" },
          { tradeId: "h3", symbol: "MSFT", side: "buy", quantity: 5, price: 250, tradeDate: "2025-03-01" },
          { tradeId: "h4", symbol: "MSFT", side: "sell", quantity: 5, price: 280, tradeDate: "2025-06-01" },
        ],
        "HIFO",
        { MSFT: 290 },
        "2025-07-01",
      );
      // Highest basis lot h2 ($300) closed at $280 -> -100 short-term loss
      expect(hifo.realisedSummary.shortTerm).toBeCloseTo(-100, 6);
      // No buy within 30 days of 2025-06-01 -> no wash sale
      expect(hifo.washSales).toHaveLength(0);
      expect(hifo.lots.map((l) => l.tradeId)).toEqual(["h1", "h3"]);
    });

    it("flags wash sales when a replacement buy occurs within 30 days after a loss sale", () => {
      const wash = buildTaxLots(
        [
          { tradeId: "w1", symbol: "NVDA", side: "buy", quantity: 10, price: 100, tradeDate: "2025-01-01" },
          { tradeId: "w2", symbol: "NVDA", side: "sell", quantity: 10, price: 80, tradeDate: "2025-06-01" },
          { tradeId: "w3", symbol: "NVDA", side: "buy", quantity: 5, price: 82, tradeDate: "2025-06-15" },
        ],
        "FIFO",
        { NVDA: 85 },
        "2025-07-01",
      );
      expect(wash.washSales).toHaveLength(1);
      expect(wash.washSales[0]!.sellTradeId).toBe("w2");
      expect(wash.washSales[0]!.buyTradeId).toBe("w3");
      expect(wash.washSales[0]!.daysApart).toBe(14);
      expect(wash.washSales[0]!.lossAmount).toBeCloseTo(200, 6);
    });
  });
});
