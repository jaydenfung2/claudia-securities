import { describe, expect, it } from "vitest";
import type { FxRate } from "@shared/api/market";
import type { Position, Trade } from "@shared/api/types";
import { aggregateCashBalances, buildSettlementLadder, computeFxSweeps } from "../cashMath";

function makeTrade(overrides: Partial<Trade>): Trade {
  return {
    tradeId: overrides.tradeId ?? "t1",
    securityId: overrides.securityId ?? "sec_1",
    symbol: overrides.symbol ?? "AAPL",
    exchange: overrides.exchange ?? "XNAS",
    name: overrides.name ?? "Apple Inc",
    currency: overrides.currency ?? "USD",
    side: overrides.side ?? "buy",
    quantity: overrides.quantity ?? "10",
    price: overrides.price ?? "100",
    fees: overrides.fees ?? "0",
    tradeDate: overrides.tradeDate ?? "2026-12-18",
    settleDate: overrides.settleDate === undefined ? "2026-12-20" : overrides.settleDate,
    status: overrides.status ?? "booked",
    supersedes: overrides.supersedes ?? null,
    note: overrides.note ?? null,
    fxRate: overrides.fxRate ?? "0.8",
    settlementCurrency: overrides.settlementCurrency ?? "GBP",
    linkedTradeId: overrides.linkedTradeId ?? null,
    createdBy: overrides.createdBy ?? "tester",
    createdAt: overrides.createdAt ?? "2026-12-18T10:00:00Z",
    version: overrides.version ?? 1,
  };
}

function makeFx(rate: string, source: FxRate["source"] = "yahoo"): FxRate {
  return { rate, asOf: "2026-12-19T12:00:00Z", source, stale: false };
}

describe("cashMath — aggregateCashBalances", () => {
  it("computes free cash, short proceeds, and total cash with GBP conversion", () => {
    const trades: Trade[] = [
      makeTrade({ tradeId: "t_buy", symbol: "VOD", exchange: "XLON", currency: "GBX", side: "buy", quantity: "1000", price: "100", fxRate: "0.01", settlementCurrency: "GBP" }), // 1,000 GBP out
      makeTrade({ tradeId: "t_short", securityId: "sec_2", symbol: "TSLA", exchange: "XNAS", currency: "USD", side: "short", quantity: "5", price: "200", fxRate: "0.8", settlementCurrency: "GBP" }), // 800 GBP short proceeds
    ];

    const summary = aggregateCashBalances({
      startingCapital: "10000",
      baseCurrency: "GBP",
      trades,
      fx: { USD: makeFx("0.8") },
    });

    expect(summary.freeCashBase).toBeCloseTo(9000, 6);
    expect(summary.shortProceedsBase).toBeCloseTo(800, 6);
    expect(summary.foreignCashBase).toBeCloseTo(0, 6);
    expect(summary.totalCashBase).toBeCloseTo(9800, 6);
    expect(summary.grossBufferBase).toBeCloseTo(9800, 6);
    expect(summary.netBufferBase).toBeCloseTo(9000, 6);
    expect(summary.totalNavBase).toBeCloseTo(10000, 6);
  });

  it("includes CASH:<CCY> trades and extra assetClass=cash positions, handling overdrafts", () => {
    const trades: Trade[] = [
      makeTrade({
        tradeId: "t_fx",
        securityId: "cash_usd",
        symbol: "USD",
        exchange: "CASH",
        name: "USD Cash",
        currency: "GBP",
        side: "sell",
        quantity: "500",
        price: "0.8",
        fxRate: "1",
        settlementCurrency: "USD",
        linkedTradeId: "parent_1",
      }),
    ];
    const extraPositions: Position[] = [
      {
        securityId: "cash_eur",
        symbol: "EUR",
        exchange: "CASH",
        name: "EUR Cash",
        assetClass: "cash",
        currency: "EUR",
        quantity: "1000",
        avgCost: "0.85",
        realisedPnl: "0",
        updatedAt: "2026-12-19T12:00:00Z",
      },
      {
        securityId: "cash_gbx",
        symbol: "CASH:GBX",
        exchange: "XLON",
        name: "GBX Cash",
        assetClass: "cash",
        currency: "GBX",
        quantity: "5000", // 50 GBP
        avgCost: "0.01",
        realisedPnl: "0",
        updatedAt: "2026-12-19T12:00:00Z",
      },
    ];

    const summary = aggregateCashBalances({
      startingCapital: "10000",
      baseCurrency: "GBP",
      trades,
      positions: extraPositions,
      fx: { USD: makeFx("0.79"), EUR: makeFx("0.86") },
    });

    const usdRow = summary.rows.find((r) => r.currency === "USD");
    const eurRow = summary.rows.find((r) => r.currency === "EUR");
    const gbxRow = summary.rows.find((r) => r.currency === "GBX");

    expect(usdRow?.balanceLocal).toBeCloseTo(-500, 6);
    expect(usdRow?.valueBase).toBeCloseTo(-395, 6);
    expect(usdRow?.isNegative).toBe(true);

    expect(eurRow?.balanceLocal).toBeCloseTo(1000, 6);
    expect(eurRow?.valueBase).toBeCloseTo(860, 6);
    expect(eurRow?.fxPnlBase).toBeCloseTo(10, 6);

    expect(gbxRow?.valueBase).toBeCloseTo(50, 6);
    expect(gbxRow?.fxToBase).toBeCloseTo(0.01, 8);

    expect(summary.positiveForeignCashBase).toBeCloseTo(910, 6);
    expect(summary.negativeForeignCashBase).toBeCloseTo(-395, 6);
    expect(summary.foreignCashBase).toBeCloseTo(515, 6);
    expect(summary.grossBufferBase).toBeCloseTo(10910, 6);
    expect(summary.netBufferBase).toBeCloseTo(10515, 6);
  });
});

describe("cashMath — buildSettlementLadder", () => {
  it("groups booked and proposed trades by settleDate, excludes past/cancelled/superseded/linked legs", () => {
    const trades: Trade[] = [
      // Past settlement -> excluded
      makeTrade({ tradeId: "past", settleDate: "2026-12-18", side: "buy", quantity: "10", price: "100", fxRate: "0.8" }),
      // Cancelled -> excluded
      makeTrade({ tradeId: "canc", settleDate: "2026-12-21", status: "cancelled" }),
      // Superseded booked trade -> excluded
      makeTrade({ tradeId: "old", settleDate: "2026-12-21", status: "booked", quantity: "1", price: "50" }),
      makeTrade({ tradeId: "new", settleDate: "2026-12-21", status: "booked", supersedes: "old", side: "buy", quantity: "10", price: "100", fees: "5", currency: "USD", fxRate: "0.8" }),
      // Linked cash leg -> excluded to prevent double counting
      makeTrade({ tradeId: "linked", exchange: "CASH", symbol: "USD", settleDate: "2026-12-21", linkedTradeId: "new", side: "sell", quantity: "1005", price: "0.8", currency: "GBP", fxRate: "1" }),
      // Proposed trade on same date (T+1)
      makeTrade({ tradeId: "prop_1", symbol: "VOD", exchange: "XLON", currency: "GBX", settleDate: "2026-12-21", status: "proposed", side: "sell", quantity: "10000", price: "100", fees: "100", fxRate: "0.01" }),
      // Booked short on T+2
      makeTrade({ tradeId: "t2_short", symbol: "MSFT", settleDate: "2026-12-22", status: "booked", side: "short", quantity: "2", price: "400", fees: "0", currency: "USD", fxRate: "0.8" }),
    ];

    const ladder = buildSettlementLadder({
      trades,
      today: "2026-12-20",
      baseCurrency: "GBP",
      fx: { USD: makeFx("0.8") },
    });

    expect(ladder.buckets).toHaveLength(2);
    expect(ladder.bookedTradeCount).toBe(2);
    expect(ladder.proposedTradeCount).toBe(1);

    const b1 = ladder.buckets[0]!;
    expect(b1.settleDate).toBe("2026-12-21");
    expect(b1.daysOut).toBe(1);
    expect(b1.bookedCount).toBe(1);
    expect(b1.proposedCount).toBe(1);
    expect(b1.netByCurrency["USD"]).toBeCloseTo(-1005, 6);
    expect(b1.netByCurrency["GBP"]).toBeCloseTo(9999, 6); // (10000*100 - 100) * 0.01 = 9,999 GBP
    expect(b1.bookedNetBase).toBeCloseTo(-804, 6); // -1005 * 0.8
    expect(b1.proposedNetBase).toBeCloseTo(9999, 6);
    expect(b1.netBase).toBeCloseTo(9195, 6);

    const b2 = ladder.buckets[1]!;
    expect(b2.settleDate).toBe("2026-12-22");
    expect(b2.daysOut).toBe(2);
    expect(b2.bookedNetBase).toBeCloseTo(640, 6); // 800 * 0.8
    expect(b2.cumulativeBase).toBeCloseTo(9835, 6); // 9195 + 640
  });

  it("supports statusFilter=booked and statusFilter=proposed", () => {
    const trades: Trade[] = [
      makeTrade({ tradeId: "b1", settleDate: "2026-12-21", status: "booked", quantity: "1", price: "100", fxRate: "1", currency: "GBP" }),
      makeTrade({ tradeId: "p1", settleDate: "2026-12-21", status: "proposed", quantity: "2", price: "100", fxRate: "1", currency: "GBP" }),
    ];

    const bookedOnly = buildSettlementLadder({ trades, today: "2026-12-20", statusFilter: "booked" });
    expect(bookedOnly.bookedTradeCount).toBe(1);
    expect(bookedOnly.proposedTradeCount).toBe(0);

    const proposedOnly = buildSettlementLadder({ trades, today: "2026-12-20", statusFilter: "proposed" });
    expect(proposedOnly.bookedTradeCount).toBe(0);
    expect(proposedOnly.proposedTradeCount).toBe(1);
  });
});

describe("cashMath — computeFxSweeps", () => {
  it("detects negative foreign cash legs, rounds cover units up to 2dp, and reports funding coverage", () => {
    const extraPositions: Position[] = [
      {
        securityId: "cash_usd",
        symbol: "USD",
        exchange: "CASH",
        name: "USD Cash",
        assetClass: "cash",
        currency: "USD",
        quantity: "-1000.001",
        avgCost: "0.78",
        realisedPnl: "0",
        updatedAt: "2026-12-19T12:00:00Z",
      },
      {
        securityId: "cash_eur",
        symbol: "EUR",
        exchange: "CASH",
        name: "EUR Cash",
        assetClass: "cash",
        currency: "EUR",
        quantity: "250",
        avgCost: "0.85",
        realisedPnl: "0",
        updatedAt: "2026-12-19T12:00:00Z",
      },
    ];

    const summary = aggregateCashBalances({
      startingCapital: "500",
      baseCurrency: "GBP",
      trades: [],
      positions: extraPositions,
      fx: { USD: makeFx("0.8"), EUR: makeFx("0.85") },
    });

    const plan = computeFxSweeps({ summary, fx: { USD: makeFx("0.8"), EUR: makeFx("0.85") } });
    expect(plan.suggestions).toHaveLength(1);
    const usd = plan.suggestions[0]!;
    expect(usd.currency).toBe("USD");
    expect(usd.exactUnits).toBeCloseTo(1000.001, 6);
    expect(usd.suggestedUnits).toBeCloseTo(1000.01, 6);
    expect(usd.spotFxToBase).toBeCloseTo(0.8, 6);
    expect(usd.rateSource).toBe("live");
    expect(usd.estimatedCostBase).toBeCloseTo(800.008, 6);
    expect(usd.tradeParams).toEqual({
      command: "TRADE",
      subpage: "FX",
      options: { ccy: "USD", side: "buy", qty: "1000.01" },
    });
    expect(usd.commandPreview).toBe("TRADE FX ccy=USD side=buy qty=1000.01");
    expect(plan.canCoverAll).toBe(false);
    expect(plan.remainingFreeCashBase).toBeCloseTo(-300.008, 6);
  });

  it("marks plan covered when there are no deficits or free cash suffices", () => {
    const summary = aggregateCashBalances({
      startingCapital: "5000",
      baseCurrency: "GBP",
      trades: [],
      fx: {},
    });
    const plan = computeFxSweeps({ summary });
    expect(plan.suggestions).toEqual([]);
    expect(plan.totalCoverCostBase).toBe(0);
    expect(plan.canCoverAll).toBe(true);
  });
});
