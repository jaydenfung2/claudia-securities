import { describe, expect, it } from "vitest";
import type { Trade } from "@shared/api/types";
import { buildHistoricalPortfolioCurve, computeSizing, evaluatePortfolio } from "./valuation";

function mkTrade(over: Partial<Trade> & Pick<Trade, "tradeId" | "securityId" | "symbol" | "side" | "quantity" | "price" | "tradeDate">): Trade {
  return {
    exchange: "XNAS",
    name: over.symbol,
    currency: "USD",
    fees: "0",
    settleDate: over.tradeDate,
    status: "booked",
    supersedes: null,
    note: null,
    fxRate: "1",
    settlementCurrency: "GBP",
    sizingMode: "gbp_notional",
    execPriceSource: "test",
    linkedTradeId: null,
    createdBy: "JF",
    createdAt: `${over.tradeDate}T12:00:00Z`,
    version: 1,
    ...over,
  };
}

describe("evaluatePortfolio", () => {
  it("reconciles exact WHFS 15-trade book (10 open, 2 closed, Free Cash £5,847.10, Realised -£2.90)", () => {
    const trades: Trade[] = [
      mkTrade({ tradeId: "t1", securityId: "rddt", symbol: "RDDT", exchange: "XNYS", side: "buy", quantity: String(150 / (138.45 / 1.3344)), price: "138.45", fxRate: String(1 / 1.3344), tradeDate: "2026-10-26" }),
      mkTrade({ tradeId: "t2", securityId: "meta", symbol: "META", exchange: "XNAS", side: "buy", quantity: String(300 / (637.18 / 1.3344)), price: "637.18", fxRate: String(1 / 1.3344), tradeDate: "2026-10-26" }),
      mkTrade({ tradeId: "t3", securityId: "lly", symbol: "LLY", exchange: "XNYS", side: "buy", quantity: String(300 / (1394 / 1.34406)), price: "1394", fxRate: String(1 / 1.34406), tradeDate: "2026-11-09" }),
      mkTrade({ tradeId: "t4", securityId: "ufiv", symbol: "UFIV", exchange: "XNAS", side: "buy", quantity: String(2000 / (47.32 / 1.34406)), price: "47.32", fxRate: String(1 / 1.34406), tradeDate: "2026-11-09" }),
      mkTrade({ tradeId: "t5", securityId: "koz1", symbol: "KOZ1", exchange: "XFRA", currency: "EUR", side: "buy", quantity: String(300 / (31.55 / 1.19767)), price: "31.55", fxRate: String(1 / 1.19767), tradeDate: "2026-11-09" }),
      mkTrade({ tradeId: "t6", securityId: "nflx", symbol: "NFLX", exchange: "XNAS", side: "buy", quantity: String(200 / (61.66 / 1.31839)), price: "61.66", fxRate: String(1 / 1.31839), tradeDate: "2026-11-16" }),
      mkTrade({ tradeId: "t7", securityId: "azn", symbol: "AZN", exchange: "XLON", currency: "GBX", side: "buy", quantity: String(300 / (14056 * 0.01)), price: "14056", fxRate: "0.01", tradeDate: "2026-11-16" }),
      mkTrade({ tradeId: "t8", securityId: "rddt", symbol: "RDDT", exchange: "XNYS", side: "sell", quantity: String(150 / (138.45 / 1.3344)), price: "89.83", fxRate: String(1 / 1.30329), tradeDate: "2026-11-23" }),
      mkTrade({ tradeId: "t9", securityId: "onon", symbol: "ONON", exchange: "XNYS", side: "buy", quantity: String(150 / (30.89 / 1.30329)), price: "30.89", fxRate: String(1 / 1.30329), tradeDate: "2026-11-23" }),
      mkTrade({ tradeId: "t10", securityId: "copx", symbol: "COPX", exchange: "ARCX", side: "buy", quantity: String(300 / (60.33 / 1.30329)), price: "60.33", fxRate: String(1 / 1.30329), tradeDate: "2026-11-23" }),
      mkTrade({ tradeId: "t11", securityId: "wm", symbol: "WM", exchange: "XNYS", side: "buy", quantity: String(300 / (244.15 / 1.304165)), price: "244.15", fxRate: String(1 / 1.304165), tradeDate: "2026-11-30" }),
      mkTrade({ tradeId: "t12", securityId: "rprx", symbol: "RPRX", exchange: "XNAS", side: "buy", quantity: String(150 / (69.21 / 1.304165)), price: "69.21", fxRate: String(1 / 1.304165), tradeDate: "2026-11-30" }),
      mkTrade({ tradeId: "t13", securityId: "cord", symbol: "CORD", exchange: "BATS", side: "buy", quantity: String(150 / (3.1 / 1.304165)), price: "3.1", fxRate: String(1 / 1.304165), tradeDate: "2026-11-30" }),
      mkTrade({ tradeId: "t14", securityId: "cord", symbol: "CORD", exchange: "BATS", side: "sell", quantity: String(150 / (3.1 / 1.304165)), price: "3.6", fxRate: String(1 / 1.30173), tradeDate: "2026-12-02" }),
      mkTrade({ tradeId: "t15", securityId: "koz1", symbol: "KOZ1", exchange: "XFRA", currency: "EUR", side: "sell", quantity: String(150 / (31.55 / 1.19767)), price: "36.43", fxRate: String(1 / 1.1995), tradeDate: "2026-12-04" }),
    ];
    const v = evaluatePortfolio({ startingCapital: 10_000, trades });
    expect(v.openPositions).toHaveLength(10);
    expect(v.closedPositions).toHaveLength(2);
    expect(v.freeCashGbp).toBeCloseTo(5847.10, 2);
    expect(v.totalRealisedPnlGbp).toBeCloseTo(-2.90, 2);
    // Open cost = 4150 GBP exactly (at AVCO fallback prices)
    expect(v.longMarketValueGbp).toBeCloseTo(4150.0, 2);
    expect(v.totalNavGbp).toBeCloseTo(9997.10, 2);
  });

  it("separates Free Cash and Short Proceeds and preserves NAV invariant on cover", () => {
    const tShort = mkTrade({ tradeId: "s1", securityId: "a", symbol: "A", currency: "GBP", side: "short", quantity: "10", price: "30", tradeDate: "2026-12-01" });
    const v1 = evaluatePortfolio({ startingCapital: 10_000, trades: [tShort] });
    expect(v1.freeCashGbp).toBe(10_000);
    expect(v1.shortProceedsGbp).toBe(300);
    expect(v1.shortMarketValueGbp).toBe(300);
    expect(v1.grossExposureGbp).toBe(300);
    expect(v1.netExposureGbp).toBe(-300);
    expect(v1.totalNavGbp).toBe(10_000);

    const tCover = mkTrade({ tradeId: "s2", securityId: "a", symbol: "A", currency: "GBP", side: "cover", quantity: "10", price: "25", tradeDate: "2026-12-02" });
    const v2 = evaluatePortfolio({ startingCapital: 10_000, trades: [tShort, tCover] });
    expect(v2.shortProceedsGbp).toBe(0);
    expect(v2.freeCashGbp).toBe(10_050);
    expect(v2.totalRealisedPnlGbp).toBe(50);
    expect(v2.totalNavGbp).toBe(10_050);
  });

  it("counts foreign CASH:<CCY> positions inside headline Gross and Net Exposure and avoids double-counting settled trades", () => {
    const fxBuy = mkTrade({
      tradeId: "c1", securityId: "sec_cash_usd", symbol: "USD", exchange: "CASH", currency: "GBP",
      side: "buy", quantity: "1000", price: "0.78", tradeDate: "2026-12-01",
    });
    const eqBuy = mkTrade({
      tradeId: "e1", securityId: "sec_msft", symbol: "MSFT", exchange: "XNAS", currency: "USD",
      side: "buy", quantity: "2", price: "100", fxRate: "0.80", settlementCurrency: "USD", tradeDate: "2026-12-02",
    });
    const cashLeg = mkTrade({
      tradeId: "c2", securityId: "sec_cash_usd", symbol: "USD", exchange: "CASH", currency: "GBP",
      side: "sell", quantity: "200", price: "0.80", linkedTradeId: "e1", tradeDate: "2026-12-02",
    });
    const v = evaluatePortfolio({
      startingCapital: 10_000,
      trades: [fxBuy, eqBuy, cashLeg],
      fx: { USD: { rate: "0.80", asOf: "2026-12-03T00:00:00Z", source: "yahoo", stale: false } },
    });
    const partial = evaluatePortfolio({
      startingCapital: 10000,
      trades: [{ ...fxBuy, quantity: "50" }, eqBuy, cashLeg,
        { ...cashLeg, tradeId: "c3", side: "buy", quantity: "150", fxPolicy: "funding" }],
    });
    expect(partial.freeCashGbp).toBeCloseTo(10000 - 50 * 0.78 - 150 * 0.8);
    expect(partial.foreignCashGbp).toBeCloseTo(0);
    expect(v.cashPositions).toHaveLength(1);
    expect(v.cashPositions[0]?.quantity).toBe(800);
    expect(v.foreignCashGbp).toBeCloseTo(640, 2);
    // Free cash: 10000 - 780 = 9220 (eqBuy settled in USD and cashLeg has linkedTradeId so neither hits freeCash)
    expect(v.freeCashGbp).toBeCloseTo(9220, 2);
    // Exposure counts both MSFT (£160) AND CASH:USD (£640) = £800 gross & net!
    expect(v.grossExposureGbp).toBeCloseTo(800, 2);
    expect(v.netExposureGbp).toBeCloseTo(800, 2);
    // NAV = 9220 + 800 = 10020 (initial 10000 + £4 realised FX gain + £16 unrealised FX gain)
    expect(v.totalRealisedPnlGbp).toBeCloseTo(4, 2);
    expect(v.totalUnrealisedPnlGbp).toBeCloseTo(16, 2);
    expect(v.totalNavGbp).toBeCloseTo(10_020, 2);
  });

  it("syncs sizing across all four modes", () => {
    const s = computeSizing({ mode: "pct_capital", value: 3, priceLocal: 100, fxRateToGbp: 0.75, navGbp: 12_000, startingCapitalGbp: 10_000 });
    expect(s?.gbpNotional).toBeCloseTo(300, 4);
    expect(s?.shares).toBeCloseTo(4, 4);
    expect(s?.pctNav).toBeCloseTo(2.5, 4);
  });

  it("keeps cash-adjusted NAV flat when deploying cash at purchase price", () => {
    const t = mkTrade({ tradeId: "t1", securityId: "a", symbol: "A", currency: "GBP", side: "buy", quantity: "10", price: "100", tradeDate: "2026-12-02" });
    const curve = buildHistoricalPortfolioCurve({
      startingCapital: 10_000,
      trades: [t],
      dates: ["2026-12-01", "2026-12-02", "2026-12-03"],
      posBarsBySecId: {
        a: [
          { date: "2026-12-01", open: 100, high: 100, low: 100, close: 100, volume: 1000 },
          { date: "2026-12-02", open: 100, high: 100, low: 100, close: 100, volume: 1000 },
          { date: "2026-12-03", open: 110, high: 110, low: 110, close: 110, volume: 1000 },
        ],
      },
      fxBarsByCcy: {},
    });
    expect(curve[0]?.navGbp).toBe(10_000);
    expect(curve[1]?.navGbp).toBe(10_000);
    expect(curve[2]?.navGbp).toBe(10_100);
    expect(curve[2]?.twrIndex).toBeCloseTo(101, 4);
  });
});
