import { describe, expect, it } from "vitest";
import type { Bar, Position, Trade } from "@shared/api";
import type { AlertEvent } from "@features/operations/alert/types";
import type { CustomCalEvent } from "@features/analytics/cal/types";
import {
  BRIEF_FX_PAIRS,
  buildBriefSummary,
  computeFxMove,
  computePctChange,
  extractPendingProposals,
  filterTodaysEvents,
  filterUnackedAlerts,
  parseYahooChartBars,
  pickUsHoldings,
  settleSection,
  sortMovers,
  splitMovers,
  type MoverRow,
} from "../briefMath";

const makeMover = (symbol: string, changePct: number | null): MoverRow => ({
  key: symbol,
  symbol,
  listingId: `XNAS:${symbol}`,
  name: symbol,
  currency: "USD",
  source: "Portfolio",
  side: "LONG",
  price: 100,
  prevClose: 100,
  changePct,
  stale: false,
});

const makeTrade = (id: string, status: Trade["status"], createdAt: string): Trade => ({
  tradeId: id,
  securityId: "sec_1",
  symbol: "AAPL",
  exchange: "XNAS",
  name: "Apple Inc",
  currency: "USD",
  side: "buy",
  quantity: "10",
  price: "200",
  fees: "0",
  tradeDate: "2026-12-20",
  settleDate: null,
  status,
  supersedes: null,
  note: null,
  createdBy: "JF",
  createdAt,
  version: 1,
});

describe("briefMath", () => {
  it("sorts movers by absolute % change descending with nulls last", () => {
    const rows = [
      makeMover("AAA", 1.2),
      makeMover("BBB", -4.5),
      makeMover("CCC", null),
      makeMover("DDD", 3.1),
      makeMover("EEE", -3.1),
    ];
    const sorted = sortMovers(rows);
    expect(sorted.map((r) => r.symbol)).toEqual(["BBB", "DDD", "EEE", "AAA", "CCC"]);
    expect(sortMovers(rows, 2).map((r) => r.symbol)).toEqual(["BBB", "DDD"]);

    const split = splitMovers(rows, 2);
    expect(split.gainers.map((r) => r.symbol)).toEqual(["DDD", "AAA"]);
    expect(split.losers.map((r) => r.symbol)).toEqual(["BBB", "EEE"]);
  });

  it("filters and orders today's calendar events by time UK then impact", () => {
    const events: CustomCalEvent[] = [
      { eventId: "1", title: "Tomorrow event", eventDate: "2026-12-21", timeUk: "08:00", category: "macro", impact: "high", symbol: null, note: null, createdBy: "JF", createdAt: "2026-12-19T10:00:00Z", version: 1 },
      { eventId: "2", title: "All day low", eventDate: "2026-12-20", timeUk: null, category: "custom", impact: "low", symbol: null, note: null, createdBy: "JF", createdAt: "2026-12-19T10:00:00Z", version: 1 },
      { eventId: "3", title: "UK CPI", eventDate: "2026-12-20", timeUk: "07:00", category: "macro", impact: "high", symbol: null, note: null, createdBy: "JF", createdAt: "2026-12-19T10:00:00Z", version: 1 },
      { eventId: "4", title: "All day high", eventDate: "2026-12-20", timeUk: null, category: "earnings", impact: "high", symbol: "NVDA", note: null, createdBy: "JF", createdAt: "2026-12-19T10:00:00Z", version: 1 },
      { eventId: "5", title: "US Claims", eventDate: "2026-12-20", timeUk: "13:30", category: "macro", impact: "medium", symbol: null, note: null, createdBy: "JF", createdAt: "2026-12-19T10:00:00Z", version: 1 },
    ];
    const today = filterTodaysEvents(events, "2026-12-20");
    expect(today.map((e) => e.eventId)).toEqual(["3", "5", "4", "2"]);
  });

  it("extracts pending proposals across portfolios and unacked alerts", () => {
    const proposals = extractPendingProposals([
      { portfolioId: "pf_1", portfolioName: "Core", trades: [makeTrade("t1", "booked", "2026-12-20T08:00:00Z"), makeTrade("t2", "proposed", "2026-12-20T09:00:00Z")] },
      { portfolioId: "pf_2", portfolioName: "Macro", trades: [makeTrade("t3", "proposed", "2026-12-20T10:00:00Z"), makeTrade("t4", "rejected", "2026-12-20T11:00:00Z")] },
    ]);
    expect(proposals.map((p) => p.trade.tradeId)).toEqual(["t3", "t2"]);

    const alerts: AlertEvent[] = [
      { eventId: "a1", ruleId: null, symbol: "AAPL", message: "Hit", triggeredValue: 200, triggeredAt: "2026-12-20T08:00:00Z", acked: true, ackedBy: "JF", ackedAt: "2026-12-20T08:10:00Z" },
      { eventId: "a2", ruleId: null, symbol: "NVDA", message: "Up 5%", triggeredValue: 5, triggeredAt: "2026-12-20T09:00:00Z", acked: false, ackedBy: null, ackedAt: null },
    ];
    expect(filterUnackedAlerts(alerts).map((a) => a.eventId)).toEqual(["a2"]);
  });

  it("picks unique non-cash US holdings up to limit", () => {
    const positions: Position[] = [
      { securityId: "1", symbol: "AZN", exchange: "XLON", name: "AstraZeneca", assetClass: "Equity", currency: "GBX", quantity: "100", avgCost: "10000", realisedPnl: "0", updatedAt: "2026-12-20T00:00:00Z" },
      { securityId: "2", symbol: "USD", exchange: "CASH", name: "US Dollar Cash", assetClass: "Cash", currency: "USD", quantity: "5000", avgCost: "1", realisedPnl: "0", updatedAt: "2026-12-20T00:00:00Z" },
      { securityId: "3", symbol: "AAPL", exchange: "XNAS", name: "Apple", assetClass: "Equity", currency: "USD", quantity: "0", avgCost: "0", realisedPnl: "10", updatedAt: "2026-12-20T00:00:00Z" },
      { securityId: "4", symbol: "MSFT", exchange: "XNAS", name: "Microsoft", assetClass: "Equity", currency: "USD", quantity: "20", avgCost: "400", realisedPnl: "0", updatedAt: "2026-12-20T00:00:00Z" },
      { securityId: "5", symbol: "JPM", exchange: "XNYS", name: "JPMorgan", assetClass: "Equity", currency: "USD", quantity: "-10", avgCost: "200", realisedPnl: "0", updatedAt: "2026-12-20T00:00:00Z" },
    ];
    expect(pickUsHoldings(positions, 5).map((p) => p.listingId)).toEqual(["XNAS:MSFT", "XNYS:JPM"]);
  });

  it("computes FX moves and parses Yahoo chart JSON safely", () => {
    const bars: Bar[] = [
      { date: "2026-12-18", open: 1.25, high: 1.26, low: 1.24, close: 1.25, volume: null },
      { date: "2026-12-19", open: 1.25, high: 1.27, low: 1.25, close: 1.2625, volume: null },
    ];
    const fx = computeFxMove(BRIEF_FX_PAIRS[0]!, bars, "api");
    expect(fx.spot).toBe(1.2625);
    expect(fx.changePct).toBeCloseTo(1.0, 6);
    expect(computePctChange(100, 0)).toBeNull();

    const parsed = parseYahooChartBars(
      JSON.stringify({
        chart: {
          result: [{ timestamp: [1734480000, 1734566400], indicators: { quote: [{ close: [1.25, 1.26], open: [1.24, 1.25], high: [1.26, 1.27], low: [1.24, 1.25], volume: [null, null] }] } }],
        },
      }),
    );
    expect(parsed).toHaveLength(2);
    expect(parseYahooChartBars("{bad json")).toEqual([]);
  });

  it("aggregates partial sections without failing when individual promises reject", () => {
    const summary = buildBriefSummary({
      movers: settleSection({ status: "fulfilled", value: [makeMover("NVDA", 2.5)] }, [], "Movers"),
      fx: settleSection({ status: "rejected", reason: new Error("FX timeout") }, [], "FX"),
      calendar: settleSection({ status: "fulfilled", value: [] }, [], "Calendar"),
      alerts: settleSection({ status: "rejected", reason: new Error("Alert 500") }, [], "Alerts"),
      proposals: settleSection({ status: "fulfilled", value: [] }, [], "Proposals"),
      filings: settleSection({ status: "fulfilled", value: [] }, [], "Filings"),
    });
    expect(summary.moversCount).toBe(1);
    expect(summary.fxLoaded).toBe(0);
    expect(summary.failedSections).toEqual(["FX", "Alerts"]);
  });
});
