import { describe, expect, it } from "vitest";
import type { Bar, Trade } from "@shared/api";
import {
  computeBrinson,
  computeDateBoundedReturn,
  computeDrawdownSeries,
  computeMonthlyReturns,
  computePerfStats,
  computeRollingMetrics,
  computeTradeAwareBrinsonGroups,
  computeTwr,
  computeXirr,
} from "../attrMath";

describe("computeTwr", () => {
  it("returns 0 for empty or non-finite inputs", () => {
    expect(computeTwr([])).toBe(0);
    expect(computeTwr([Number.NaN, Number.POSITIVE_INFINITY])).toBe(0);
  });

  it("chain-links period returns correctly", () => {
    expect(computeTwr([0.1, -0.1])).toBeCloseTo(-0.01, 10);
    expect(computeTwr([0.05, 0.05, 0.02])).toBeCloseTo(1.05 * 1.05 * 1.02 - 1, 10);
  });
});

describe("computeXirr", () => {
  it("solves exact annual return on simple 1-year cashflows", () => {
    const r = computeXirr([
      { date: "2024-01-01", amount: -1000 },
      { date: "2024-12-31", amount: 1100 },
    ]);
    expect(r).not.toBeNull();
    expect(r!).toBeCloseTo(0.1, 4);
  });

  it("handles multiple cashflows with non-trivial IRR", () => {
    const r = computeXirr([
      { date: "2024-01-01", amount: -1000 },
      { date: "2024-07-01", amount: -500 },
      { date: "2025-01-01", amount: 1750 },
    ]);
    expect(r).not.toBeNull();
    // Verify NPV is ~0 at solved rate
    const t0 = Date.parse("2024-01-01T00:00:00Z");
    const cfs = [
      { date: "2024-01-01", amount: -1000 },
      { date: "2024-07-01", amount: -500 },
      { date: "2025-01-01", amount: 1750 },
    ];
    const npv = cfs.reduce((s, c) => {
      const yrs = (Date.parse(`${c.date}T00:00:00Z`) - t0) / (365 * 86_400_000);
      return s + c.amount / (1 + r!) ** yrs;
    }, 0);
    expect(Math.abs(npv)).toBeLessThan(1e-4);
  });

  it("returns null when cashflows lack sign change or date span", () => {
    expect(computeXirr([])).toBeNull();
    expect(computeXirr([{ date: "2024-01-01", amount: -100 }])).toBeNull();
    expect(
      computeXirr([
        { date: "2024-01-01", amount: -100 },
        { date: "2025-01-01", amount: -50 },
      ]),
    ).toBeNull();
    expect(
      computeXirr([
        { date: "2024-01-01", amount: -100 },
        { date: "2024-01-01", amount: 120 },
      ]),
    ).toBeNull();
  });

  it("finds deep negative IRR via solver/bisection fallback", () => {
    const r = computeXirr([
      { date: "2023-01-01", amount: -1000 },
      { date: "2024-01-01", amount: 200 },
    ]);
    expect(r).not.toBeNull();
    expect(r!).toBeCloseTo(-0.8, 3);
  });
});

describe("computeDrawdownSeries", () => {
  it("computes underwater curve and max drawdown pct", () => {
    const res = computeDrawdownSeries([
      { date: "2024-01-01", value: 100 },
      { date: "2024-01-02", value: 120 },
      { date: "2024-01-03", value: 90 },
      { date: "2024-01-04", value: 110 },
      { date: "2024-01-05", value: 130 },
    ]);
    expect(res.series.map((p) => p.value)).toEqual([0, 0, -25, ((110 - 120) / 120) * 100, 0]);
    expect(res.maxDrawdownPct).toBeCloseTo(-25, 8);
  });

  it("handles empty curve", () => {
    expect(computeDrawdownSeries([])).toEqual({ series: [], maxDrawdownPct: 0 });
  });
});

describe("computePerfStats", () => {
  it("returns neutral stats for empty curve", () => {
    const s = computePerfStats([]);
    expect(s.observations).toBe(0);
    expect(s.totalReturnPct).toBe(0);
    expect(s.sharpe).toBeNull();
    expect(s.maxDrawdownPct).toBe(0);
  });

  it("computes return, volatility, Sharpe, Sortino, drawdown, win rate and profit factor", () => {
    const curve = [
      { date: "2024-01-01", value: 100 },
      { date: "2024-01-02", value: 102 },
      { date: "2024-01-03", value: 101 },
      { date: "2024-01-04", value: 105 },
      { date: "2024-01-05", value: 104 },
    ];
    const s = computePerfStats(curve, 0.02);
    expect(s.observations).toBe(5);
    expect(s.totalReturnPct).toBeCloseTo(4, 6);
    expect(s.annualizedReturnPct).not.toBeNull();
    expect(s.annualizedVolPct!).toBeGreaterThan(0);
    expect(s.sharpe).not.toBeNull();
    expect(s.sortino).not.toBeNull();
    expect(s.maxDrawdownPct).toBeCloseTo(((101 - 102) / 102) * 100, 6);
    expect(s.winRatePct).toBeCloseTo(50, 6);
    expect(s.profitFactor!).toBeGreaterThan(1);
  });
});

describe("computeMonthlyReturns", () => {
  it("aggregates year-by-month returns and compounds YTD", () => {
    const rows = computeMonthlyReturns([
      { date: "2023-12-29", value: 100 },
      { date: "2024-01-31", value: 110 },
      { date: "2024-02-29", value: 99 },
    ]);
    expect(rows).toHaveLength(2);
    const y2024 = rows.find((r) => r.year === 2024)!;
    expect(y2024.months[0]).toBeCloseTo(10, 6);
    expect(y2024.months[1]).toBeCloseTo(-10, 6);
    expect(y2024.months[2]).toBeNull();
    expect(y2024.ytdPct).toBeCloseTo(-1, 6);
  });
});

describe("computeBrinson", () => {
  it("satisfies the exact Brinson-Hood-Beebower identity", () => {
    const res = computeBrinson([
      { group: "Tech", wp: 0.5, wb: 0.3, rp: 0.12, rb: 0.08 },
      { group: "Health", wp: 0.2, wb: 0.3, rp: 0.02, rb: 0.04 },
      { group: "Energy", wp: 0.3, wb: 0.4, rp: -0.01, rb: 0.01 },
    ]);

    expect(res.totalPortfolioWeight).toBeCloseTo(1, 12);
    expect(res.totalBenchmarkWeight).toBeCloseTo(1, 12);
    expect(res.totalEffect).toBeCloseTo(res.activeReturn, 12);
    expect(res.totalAllocation + res.totalSelection + res.totalInteraction).toBeCloseTo(res.activeReturn, 12);

    const tech = res.rows[0]!;
    expect(tech.allocation).toBeCloseTo((0.5 - 0.3) * (0.08 - res.totalBenchmarkReturn), 12);
    expect(tech.selection).toBeCloseTo(0.3 * (0.12 - 0.08), 12);
    expect(tech.interaction).toBeCloseTo((0.5 - 0.3) * (0.12 - 0.08), 12);
    expect(tech.totalEffect).toBeCloseTo(tech.allocation + tech.selection + tech.interaction, 12);
  });

  it("handles empty input", () => {
    const res = computeBrinson([]);
    expect(res.rows).toEqual([]);
    expect(res.activeReturn).toBe(0);
    expect(res.totalEffect).toBe(0);
  });
});

describe("computeRollingMetrics", () => {
  it("returns empty when window exceeds observations or is too small", () => {
    const curve = [
      { date: "2024-01-01", value: 100 },
      { date: "2024-01-02", value: 101 },
    ];
    expect(computeRollingMetrics(curve, 1)).toEqual([]);
    expect(computeRollingMetrics(curve, 5)).toEqual([]);
  });

  it("produces rolling volatility and Sharpe points", () => {
    const curve = Array.from({ length: 10 }, (_, i) => ({
      date: `2024-01-${String(i + 1).padStart(2, "0")}`,
      value: 100 + i * (i % 2 === 0 ? 1.5 : 0.8),
    }));
    const pts = computeRollingMetrics(curve, 5);
    expect(pts).toHaveLength(5);
    for (const p of pts) {
      expect(Number.isFinite(p.volPct)).toBe(true);
      expect(Number.isFinite(p.sharpe)).toBe(true);
      expect(p.volPct).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("computeDateBoundedReturn", () => {
  const mkBar = (date: string, close: number): Bar => ({ date, open: close, high: close, low: close, close, volume: null });

  it("uses the last close strictly before fromDate and clips at toDate", () => {
    const bars = [
      mkBar("2026-10-30", 100),
      mkBar("2026-11-02", 105),
      mkBar("2026-11-10", 110),
      mkBar("2026-11-20", 130),
    ];
    expect(computeDateBoundedReturn(bars, "2026-11-01", "2026-11-10")).toBeCloseTo(0.1, 10);
    // Falls back to first bar in range when no prior bar exists
    expect(computeDateBoundedReturn(bars.slice(1), "2026-11-01", "2026-11-10")).toBeCloseTo(110 / 105 - 1, 10);
    // Reversed bounds normalised ascending
    expect(computeDateBoundedReturn(bars, "2026-11-10", "2026-11-01")).toBeCloseTo(0.1, 10);
    expect(computeDateBoundedReturn([], "2026-11-01", "2026-11-10")).toBe(0);
  });
});

describe("computeTradeAwareBrinsonGroups", () => {
  const mkBar = (date: string, close: number): Bar => ({ date, open: close, high: close, low: close, close, volume: null });
  const mkTrade = (over: Partial<Trade> & Pick<Trade, "tradeId" | "securityId" | "symbol" | "side" | "quantity" | "price" | "tradeDate">): Trade => ({
    exchange: "XNYS",
    name: over.symbol,
    currency: "USD",
    fees: "0",
    settleDate: over.tradeDate,
    status: "booked",
    supersedes: null,
    note: null,
    fxRate: "1",
    settlementCurrency: "GBP",
    sizingMode: "shares",
    execPriceSource: "test",
    linkedTradeId: null,
    createdBy: "JF",
    createdAt: `${over.tradeDate}T12:00:00Z`,
    version: 1,
    ...over,
  });

  it("replays mid-window entries, closed holdings, shorts, and honours historical isLiveEnd=false", () => {
    const dates = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"];
    const trades: Trade[] = [
      // Closed long held Nov 2..Nov 3 (bought 10 @ 100 on Nov 2, closed @ 110 on Nov 3) -> +10%
      mkTrade({ tradeId: "t1", securityId: "s_closed", symbol: "CLSD", exchange: "XLON", currency: "GBP", side: "buy", quantity: "10", price: "100", tradeDate: "2026-11-02" }),
      mkTrade({ tradeId: "t2", securityId: "s_closed", symbol: "CLSD", exchange: "XLON", currency: "GBP", side: "sell", quantity: "10", price: "110", tradeDate: "2026-11-03" }),
      // Mid-window entry LLY bought Nov 5 @ 200 (pre-buy Nov 2..4 prices ignored!) -> rises to 220 on Nov 6 (+10%)
      mkTrade({ tradeId: "t3", securityId: "s_lly", symbol: "LLY", exchange: "XNYS", currency: "GBP", side: "buy", quantity: "10", price: "200", tradeDate: "2026-11-05" }),
      // Short held full window falling 100 -> 90 (+10% gain for short)
      mkTrade({ tradeId: "t4", securityId: "s_sh", symbol: "SHRT", exchange: "XNAS", currency: "GBP", side: "short", quantity: "10", price: "100", tradeDate: "2026-10-30" }),
      // Future trade after window end must be ignored
      mkTrade({ tradeId: "t5", securityId: "s_lly", symbol: "LLY", exchange: "XNYS", currency: "GBP", side: "sell", quantity: "10", price: "999", tradeDate: "2026-11-12" }),
    ];

    const posBarsBySecId: Record<string, Bar[]> = {
      s_closed: [mkBar("2026-11-02", 105), mkBar("2026-11-03", 110), mkBar("2026-11-04", 200), mkBar("2026-11-06", 300)],
      s_lly: [mkBar("2026-10-30", 50), mkBar("2026-11-02", 100), mkBar("2026-11-04", 180), mkBar("2026-11-05", 200), mkBar("2026-11-06", 220)],
      s_sh: [mkBar("2026-10-30", 100), mkBar("2026-11-02", 98), mkBar("2026-11-03", 96), mkBar("2026-11-04", 94), mkBar("2026-11-05", 92), mkBar("2026-11-06", 90)],
    };

    const groups = computeTradeAwareBrinsonGroups({
      trades,
      dates,
      anchorPrevDate: "2026-10-30",
      posBarsBySecId,
      fxBarsByCcy: {},
      liveQuotes: {
        s_lly: { price: "99999", previousClose: null, currency: "GBP", asOf: "2026-12-01T00:00:00Z", source: "yahoo", marketOpen: null, stale: false },
      },
      isLiveEnd: false,
      groupKeyOf: (m) => m.symbol,
    });

    const bySym = new Map(groups.map((g) => [g.group, g]));
    // Weights sum exactly to 1
    expect(groups.reduce((s, g) => s + g.wp, 0)).toBeCloseTo(1, 12);

    // Closed long: Nov 2 (100->105 = +5%), Nov 3 (105->110 = +4.76%), stopped Nov 4..6 -> total +10%
    expect(bySym.get("CLSD")!.rp).toBeCloseTo(0.1, 8);
    // Mid-window entry LLY: Nov 5 (200->200 = 0%), Nov 6 (200->220 = +10%), live quote 99999 ignored
    expect(bySym.get("LLY")!.rp).toBeCloseTo(0.1, 8);
    // Daily-compounded short falling 100->98->96->94->92->90:
    // (102/100)*(100/98)*(98/96)*(96/94)*(94/92) - 1 = 10/92 (~ +10.87%)
    expect(bySym.get("SHRT")!.rp).toBeCloseTo(10 / 92, 8);

    // Exact BHB identity when combined with computeBrinson
    const bhb = computeBrinson(
      groups.map((g) => ({ group: g.group, wp: g.wp, wb: 1 / groups.length, rp: g.rp, rb: 0.05 })),
    );
    expect(bhb.totalAllocation + bhb.totalSelection + bhb.totalInteraction).toBeCloseTo(bhb.activeReturn, 12);
    expect(bhb.totalEffect).toBeCloseTo(bhb.activeReturn, 12);
  });
});
