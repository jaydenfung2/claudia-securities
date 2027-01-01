import { describe, expect, it } from "vitest";
import type { Bar, Trade } from "@shared/api";
import { computeFactorPnl } from "../factorPnlMath";
import {
  aggregateBySector,
  computePnlDecomposition,
  decomposeHoldingPnl,
  fixedFxToGbp,
  gbpPerUnitFromPair,
  parsePnlWindow,
  resolveBaselineBar,
  resolveTradeAdjustedBaseline,
  windowStartDate,
} from "../pnlMath";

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
    fxRate: "0.8",
    settlementCurrency: "GBP",
    sizingMode: "shares",
    execPriceSource: "test",
    linkedTradeId: null,
    createdBy: "JF",
    createdAt: `${over.tradeDate}T12:00:00Z`,
    version: 1,
    ...over,
  };
}

describe("pnlMath", () => {
  it("satisfies exact Local + FX + Cross === Total GBP P&L identity for longs and shorts", () => {
    const longUsd = decomposeHoldingPnl(50, 100, 112, 0.78, 0.81);
    const directLong = 50 * (112 * 0.81 - 100 * 0.78);
    expect(longUsd.localPnlGbp + longUsd.fxPnlGbp + longUsd.crossPnlGbp).toBeCloseTo(longUsd.totalPnlGbp, 10);
    expect(longUsd.totalPnlGbp).toBeCloseTo(directLong, 10);
    expect(longUsd.localPnlGbp).toBeCloseTo(50 * 12 * 0.78, 10);
    expect(longUsd.fxPnlGbp).toBeCloseTo(50 * 100 * 0.03, 10);
    expect(longUsd.crossPnlGbp).toBeCloseTo(50 * 12 * 0.03, 10);

    const shortEur = decomposeHoldingPnl(-40, 200, 185, 0.86, 0.84);
    const directShort = -40 * (185 * 0.84 - 200 * 0.86);
    expect(shortEur.localPnlGbp + shortEur.fxPnlGbp + shortEur.crossPnlGbp).toBeCloseTo(shortEur.totalPnlGbp, 10);
    expect(shortEur.totalPnlGbp).toBeCloseTo(directShort, 10);
  });

  it("scales GBX (pence) exactly at 0.01 GBP with zero FX/cross term", () => {
    expect(fixedFxToGbp("GBX")).toBe(0.01);
    expect(fixedFxToGbp("GBP")).toBe(1);
    expect(fixedFxToGbp("USD")).toBeNull();

    // Even if caller mistakenly passes fx=1, computePnlDecomposition enforces fixed GBX=0.01.
    const res = computePnlDecomposition([
      {
        securityId: "sec_azn",
        symbol: "AZN",
        exchange: "XLON",
        listingId: "XLON:AZN",
        name: "AstraZeneca",
        assetClass: "Equity",
        currency: "GBX",
        quantity: 100,
        p0: 1000, // £10.00
        p1: 1100, // £11.00
        fx0ToGbp: 1,
        fx1ToGbp: 1,
        sector: "Healthcare",
      },
    ]);
    expect(res.totalPnlGbp).toBeCloseTo(100, 10); // +£100.00, NOT +£10,000
    expect(res.localPnlGbp).toBeCloseTo(100, 10);
    expect(res.fxPnlGbp).toBe(0);
    expect(res.crossPnlGbp).toBe(0);
    expect(res.totalMarketValueGbp).toBeCloseTo(1100, 10);
    expect(res.residualGbp).toBeCloseTo(0, 10);
  });

  it("computes window start dates accurately for 1D/1W/WTD/1M/MTD/QTD/YTD/1Y", () => {
    expect(parsePnlWindow("mtd")).toBe("MTD");
    expect(parsePnlWindow("1w")).toBe("1W");
    expect(parsePnlWindow("1m")).toBe("1M");
    expect(parsePnlWindow("1y")).toBe("1Y");
    expect(parsePnlWindow("invalid")).toBe("1D");

    // 2026-12-20 is Sunday.
    expect(windowStartDate("1D", "2026-12-20")).toBe("2026-12-18");
    expect(windowStartDate("1W", "2026-12-20")).toBe("2026-12-13");
    expect(windowStartDate("WTD", "2026-12-20")).toBe("2026-12-14");
    expect(windowStartDate("1M", "2026-12-20")).toBe("2026-11-20");
    expect(windowStartDate("MTD", "2026-12-20")).toBe("2026-12-01");
    expect(windowStartDate("QTD", "2026-12-20")).toBe("2026-10-01");
    expect(windowStartDate("YTD", "2026-12-20")).toBe("2026-01-01");
    expect(windowStartDate("1Y", "2026-12-20")).toBe("2025-12-20");

    // Calendar month-end and leap-year clamping.
    expect(windowStartDate("1M", "2026-03-31")).toBe("2026-02-28");
    expect(windowStartDate("1M", "2024-03-31")).toBe("2024-02-29");
    expect(windowStartDate("1M", "2026-01-15")).toBe("2025-12-15");
    expect(windowStartDate("1Y", "2024-02-29")).toBe("2023-02-28");

    // Monday 1D goes back to Friday.
    expect(windowStartDate("1D", "2026-12-21")).toBe("2026-12-18");
    expect(windowStartDate("WTD", "2026-12-21")).toBe("2026-12-21");
    expect(windowStartDate("QTD", "2026-05-15")).toBe("2026-04-01");
  });

  it("resolves baseline bars for 1D and multi-day windows", () => {
    const bars: Bar[] = [
      { date: "2025-12-18", open: 10, high: 10, low: 10, close: 90, volume: null },
      { date: "2026-11-18", open: 10, high: 10, low: 10, close: 98, volume: null },
      { date: "2026-11-30", open: 10, high: 10, low: 10, close: 100, volume: null },
      { date: "2026-12-01", open: 10, high: 10, low: 10, close: 102, volume: null },
      { date: "2026-12-11", open: 10, high: 10, low: 10, close: 105, volume: null },
      { date: "2026-12-18", open: 10, high: 10, low: 10, close: 108, volume: null },
      { date: "2026-12-19", open: 10, high: 10, low: 10, close: 110, volume: null },
    ];
    const d1 = resolveBaselineBar(bars, "1D", "2026-12-20");
    expect(d1.startBar?.date).toBe("2026-12-18");
    expect(d1.endBar?.date).toBe("2026-12-19");

    const w1 = resolveBaselineBar(bars, "1W", "2026-12-20");
    expect(w1.startBar?.date).toBe("2026-12-11");
    expect(w1.endBar?.date).toBe("2026-12-19");
    expect(w1.truncated).toBe(false);

    const m1 = resolveBaselineBar(bars, "1M", "2026-12-20");
    expect(m1.startBar?.date).toBe("2026-11-18");
    expect(m1.truncated).toBe(false);

    const mtd = resolveBaselineBar(bars, "MTD", "2026-12-20");
    expect(mtd.startBar?.date).toBe("2026-11-30");
    expect(mtd.endBar?.date).toBe("2026-12-19");
    expect(mtd.truncated).toBe(false);

    const y1 = resolveBaselineBar(bars, "1Y", "2026-12-20");
    expect(y1.startBar?.date).toBe("2025-12-18");
    expect(y1.truncated).toBe(false);

    const ytd = resolveBaselineBar(bars, "YTD", "2026-12-20");
    expect(ytd.startBar?.date).toBe("2025-12-18");
    expect(ytd.truncated).toBe(false);
  });

  it("aggregates Long/Short, Currency, Sector (with fallbacks), and Realised/Unrealised", () => {
    expect(gbpPerUnitFromPair("FX:GBPUSD", 1.25)).toBeCloseTo(0.8, 10);
    expect(gbpPerUnitFromPair("EURGBP", 0.85)).toBeCloseTo(0.85, 10);

    const res = computePnlDecomposition(
      [
        {
          securityId: "s1", symbol: "NVDA", exchange: "XNAS", listingId: "XNAS:NVDA", name: "Nvidia",
          assetClass: "Equity", currency: "USD", quantity: 10, p0: 100, p1: 110, fx0ToGbp: 0.8, fx1ToGbp: 0.8,
          sector: "Technology", realisedGbp: 25, unrealisedAvcoGbp: 80,
        },
        {
          securityId: "s2", symbol: "INTC", exchange: "XNAS", listingId: "XNAS:INTC", name: "Intel",
          assetClass: "Equity", currency: "USD", quantity: -10, p0: 50, p1: 45, fx0ToGbp: 0.8, fx1ToGbp: 0.8,
          sector: "Technology", realisedGbp: 0, unrealisedAvcoGbp: 40,
        },
        {
          securityId: "s3", symbol: "GLD", exchange: "ARCX", listingId: "ARCX:GLD", name: "Gold ETF",
          assetClass: "Commodity", currency: "USD", quantity: 5, p0: 200, p1: 196, fx0ToGbp: 0.8, fx1ToGbp: 0.82,
          sector: null, realisedGbp: -10, unrealisedAvcoGbp: 4,
        },
        {
          securityId: "s4", symbol: "XYZ", exchange: "XLON", listingId: "XLON:XYZ", name: "Mystery",
          assetClass: "", currency: "GBP", quantity: 1, p0: 50, p1: 40, fx0ToGbp: 1, fx1ToGbp: 1,
          sector: "", realisedGbp: 0, unrealisedAvcoGbp: -10,
        },
      ],
      100, // extra realised from closed positions
    );

    expect(res.localPnlGbp + res.fxPnlGbp + res.crossPnlGbp).toBeCloseTo(res.totalPnlGbp, 10);
    expect(res.residualGbp).toBeCloseTo(0, 10);
    expect(res.long.count).toBe(3);
    expect(res.short.count).toBe(1);
    expect(res.short.totalPnlGbp).toBeCloseTo(40, 10);
    expect(res.realisedGbp).toBeCloseTo(115, 10);
    expect(res.unrealisedGbp).toBeCloseTo(114, 10);

    const bySec = aggregateBySector(res.rows);
    expect(bySec.map((s) => s.sector)).toEqual(["Technology", "Commodity", "Other"]);
    const tech = bySec.find((s) => s.sector === "Technology")!;
    expect(tech.longPnlGbp).toBeCloseTo(80, 10);
    expect(tech.shortPnlGbp).toBeCloseTo(40, 10);
    expect(tech.totalPnlGbp).toBeCloseTo(120, 10);
  });

  it("adjusts baseline to entry price/FX for positions opened inside the window", () => {
    const tBuy = mkTrade({
      tradeId: "t1",
      securityId: "s_new",
      symbol: "NEW",
      side: "buy",
      quantity: "10",
      price: "150",
      fxRate: "0.8",
      tradeDate: "2026-12-15",
    });

    // Under a 1Y window, windowP0 is 50 (a year ago), but position was opened at 150 on 2026-12-15.
    const adj = resolveTradeAdjustedBaseline({
      trades: [tBuy],
      currency: "USD",
      baselineDate: "2025-12-19",
      windowStartIso: "2025-12-20",
      windowP0: 50,
      windowFx0: 0.75,
    });
    expect(adj.effectiveP0).toBeCloseTo(150, 10);
    expect(adj.effectiveFx0).toBeCloseTo(0.8, 10);
    expect(adj.addedSinceDate).toBe("2026-12-15");
    expect(adj.intraWindowLocalPnlGbp).toBe(0);

    // At live price 160 / fx 0.80, P&L is £80 (NOT £880 from 1Y ago).
    const res = computePnlDecomposition([
      {
        securityId: "s_new",
        symbol: "NEW",
        exchange: "XNAS",
        listingId: "XNAS:NEW",
        name: "New Co",
        assetClass: "Equity",
        currency: "USD",
        quantity: 10,
        p0: adj.effectiveP0,
        p1: 160,
        fx0ToGbp: adj.effectiveFx0,
        fx1ToGbp: 0.8,
        addedSinceDate: adj.addedSinceDate,
        extraLocalPnlGbp: adj.intraWindowLocalPnlGbp,
        extraFxPnlGbp: adj.intraWindowFxPnlGbp,
        extraCrossPnlGbp: adj.intraWindowCrossPnlGbp,
      },
    ]);
    expect(res.totalPnlGbp).toBeCloseTo(80, 10);
    expect(res.topContributors[0]?.totalPnlGbp).toBeCloseTo(80, 10);
    expect(res.rows[0]?.addedSinceDate).toBe("2026-12-15");
    expect(res.residualGbp).toBeCloseTo(0, 10);
  });

  it("handles mid-window adds, partial trims with zero residual, pre-window holds, shorts, and GBX", () => {
    // 1. Pre-window hold with no in-window trades stays unchanged.
    const tOld = mkTrade({
      tradeId: "old",
      securityId: "s1",
      symbol: "OLD",
      side: "buy",
      quantity: "10",
      price: "80",
      fxRate: "0.75",
      tradeDate: "2025-06-01",
    });
    const unchanged = resolveTradeAdjustedBaseline({
      trades: [tOld],
      currency: "USD",
      baselineDate: "2025-12-31",
      windowStartIso: "2026-01-01",
      windowP0: 100,
      windowFx0: 0.8,
    });
    expect(unchanged.effectiveP0).toBe(100);
    expect(unchanged.effectiveFx0).toBe(0.8);
    expect(unchanged.addedSinceDate).toBeNull();

    // 2. Held 10 @ 100 (fx 0.8) entering window, added 10 @ 120 (fx 0.8) mid-window -> blended p0 = 110.
    const tAdd = mkTrade({
      tradeId: "add",
      securityId: "s1",
      symbol: "OLD",
      side: "buy",
      quantity: "10",
      price: "120",
      fxRate: "0.8",
      tradeDate: "2026-06-01",
    });
    const added = resolveTradeAdjustedBaseline({
      trades: [tOld, tAdd],
      currency: "USD",
      baselineDate: "2025-12-31",
      windowStartIso: "2026-01-01",
      windowP0: 100,
      windowFx0: 0.8,
    });
    expect(added.effectiveP0).toBeCloseTo(110, 10);
    expect(added.addedSinceDate).toBeNull();

    // 3. Held 10 @ 100 (fx 0.8), trimmed 4 @ 130 (fx 0.85) mid-window -> realised slice + zero residual.
    const tTrim = mkTrade({
      tradeId: "trim",
      securityId: "s1",
      symbol: "OLD",
      side: "sell",
      quantity: "4",
      price: "130",
      fxRate: "0.85",
      tradeDate: "2026-06-01",
    });
    const trimmed = resolveTradeAdjustedBaseline({
      trades: [tOld, tTrim],
      currency: "USD",
      baselineDate: "2025-12-31",
      windowStartIso: "2026-01-01",
      windowP0: 100,
      windowFx0: 0.8,
    });
    // Realised on 4 shares: 4*(130*0.85 - 100*0.8) = 4*(110.5 - 80) = 122 GBP.
    expect(trimmed.intraWindowLocalPnlGbp + trimmed.intraWindowFxPnlGbp + trimmed.intraWindowCrossPnlGbp).toBeCloseTo(122, 10);
    const trimmedRes = computePnlDecomposition([
      {
        securityId: "s1",
        symbol: "OLD",
        exchange: "XNAS",
        listingId: "XNAS:OLD",
        name: "Old Co",
        assetClass: "Equity",
        currency: "USD",
        quantity: 6,
        p0: trimmed.effectiveP0,
        p1: 140,
        fx0ToGbp: trimmed.effectiveFx0,
        fx1ToGbp: 0.85,
        extraLocalPnlGbp: trimmed.intraWindowLocalPnlGbp,
        extraFxPnlGbp: trimmed.intraWindowFxPnlGbp,
        extraCrossPnlGbp: trimmed.intraWindowCrossPnlGbp,
      },
    ]);
    // Open 6 shares: 6*(140*0.85 - 100*0.8) = 6*39 = 234 GBP. Total = 234 + 122 = 356 GBP.
    expect(trimmedRes.totalPnlGbp).toBeCloseTo(356, 10);
    expect(trimmedRes.residualGbp).toBeCloseTo(0, 10);

    // 4. Short opened mid-window in GBX enforces 0.01 scaling and sets addedSinceDate.
    const tShortGbx = mkTrade({
      tradeId: "sh1",
      securityId: "s_gbx",
      symbol: "AZN",
      exchange: "XLON",
      currency: "GBX",
      side: "short",
      quantity: "100",
      price: "12000",
      fxRate: "0.01",
      tradeDate: "2026-12-10",
    });
    const shortAdj = resolveTradeAdjustedBaseline({
      trades: [tShortGbx],
      currency: "GBX",
      baselineDate: "2025-12-31",
      windowStartIso: "2026-01-01",
      windowP0: 9000,
      windowFx0: 1,
    });
    expect(shortAdj.effectiveP0).toBeCloseTo(12000, 10);
    expect(shortAdj.effectiveFx0).toBe(0.01);
    expect(shortAdj.addedSinceDate).toBe("2026-12-10");
  });

  it("attributes factor P&L day-by-day strictly on held days (mid-window buy & closed position)", () => {
    const mkBar = (date: string, close: number): Bar => ({ date, open: close, high: close, low: close, close, volume: null });
    const dates: string[] = [];
    const spyBars: Bar[] = [];
    const xlkBars: Bar[] = [];
    const tltBars: Bar[] = [];
    const nvdaBars: Bar[] = [];
    const soldBars: Bar[] = [];

    let sPx = 100;
    let xPx = 100;
    let tPx = 100;
    let nPx = 100;
    let oPx = 50;
    for (let i = 0; i < 60; i++) {
      // Business-ish consecutive dates ending 2026-11-29
      const d = new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10);
      dates.push(d);
      const rs = Math.sin(i * 0.4) * 0.012 + 0.001;
      const rx = Math.cos(i * 0.35) * 0.009;
      const rt = Math.sin(i * 0.25) * 0.005;
      const rn = 1.4 * rs + 0.4 * rx + 0.0015;
      const ro = 0.9 * rs - 0.3 * rx + 0.001;
      sPx *= 1 + rs;
      xPx *= 1 + rx;
      tPx *= 1 + rt;
      nPx *= 1 + rn;
      oPx *= 1 + ro;
      spyBars.push(mkBar(d, sPx));
      xlkBars.push(mkBar(d, xPx));
      tltBars.push(mkBar(d, tPx));
      nvdaBars.push(mkBar(d, nPx));
      soldBars.push(mkBar(d, oPx));
    }

    const buyDay = dates[56]!; // only held for last 3 days of 1M window
    const preBuyDay = dates[10]!;
    const sellDay = dates[40]!; // held early in 1M window (days ~30..40), then fully sold!

    const trades: Trade[] = [
      mkTrade({
        tradeId: "t_sold_open",
        securityId: "s_sold",
        symbol: "SOLD",
        exchange: "XNAS",
        currency: "USD",
        side: "buy",
        quantity: "100",
        price: String(soldBars[10]!.close),
        fxRate: "0.8",
        tradeDate: preBuyDay,
      }),
      mkTrade({
        tradeId: "t_sold_close",
        securityId: "s_sold",
        symbol: "SOLD",
        exchange: "XNAS",
        currency: "USD",
        side: "sell",
        quantity: "100",
        price: String(soldBars[40]!.close),
        fxRate: "0.8",
        tradeDate: sellDay,
      }),
      mkTrade({
        tradeId: "t_nvda_late",
        securityId: "s_nvda",
        symbol: "NVDA",
        exchange: "XNAS",
        currency: "USD",
        side: "buy",
        quantity: "100",
        price: String(nvdaBars[56]!.close),
        fxRate: "0.8",
        tradeDate: buyDay,
      }),
    ];

    const res = computeFactorPnl({
      windowKey: "1M",
      refDateIso: dates[59]!,
      trades,
      posBarsBySecId: { s_nvda: nvdaBars, s_sold: soldBars },
      fxBarsByCcy: { USD: { pair: "USDGBP", bars: dates.map((d) => mkBar(d, 0.8)) } },
      factorSeries: {
        SPY: spyBars.map((b) => ({ date: b.date, close: b.close })),
        XLK: xlkBars.map((b) => ({ date: b.date, close: b.close })),
        TLT: tltBars.map((b) => ({ date: b.date, close: b.close })),
      },
      sectorBySymbol: { NVDA: "Technology", SOLD: "Technology" },
      navGbp: 50_000,
      marketProxy: "SPY",
      enabledMacros: ["rates"],
    });

    const nvdaRow = res.stockRows.find((r) => r.symbol === "NVDA");
    const soldRow = res.stockRows.find((r) => r.symbol === "SOLD");
    expect(nvdaRow).toBeDefined();
    expect(soldRow).toBeDefined();

    // NVDA was bought on dates[56], so heldDays is far smaller than the full 1M window (~30 days).
    expect(nvdaRow!.closed).toBe(false);
    expect(nvdaRow!.heldDays).toBeLessThanOrEqual(4);
    expect(nvdaRow!.heldDays).toBeGreaterThanOrEqual(3);

    // SOLD was fully exited on dates[40] inside the 1M window, so it MUST appear as closed.
    expect(soldRow!.closed).toBe(true);
    expect(soldRow!.heldDays).toBeGreaterThan(5);
    expect(soldRow!.heldDays).toBeLessThan(20);

    // Exact per-stock additivity: Market + Industry + Macro + Alpha === Local, + FX + Cross === Total
    for (const r of res.stockRows) {
      expect(r.marketPnlGbp + r.industryPnlGbp + r.macroPnlGbp + r.alphaPnlGbp).toBeCloseTo(r.localPnlGbp, 6);
      expect(r.localPnlGbp + r.fxPnlGbp + r.crossPnlGbp).toBeCloseTo(r.totalPnlGbp, 6);
    }

    // Exact portfolio additivity: sum(stockRows) === totals, sum(driverRows) === totalPnlGbp
    const sumStocks = res.stockRows.reduce((s, r) => s + r.totalPnlGbp, 0);
    const sumDrivers = res.driverRows.reduce((s, r) => s + r.pnlGbp, 0);
    expect(sumStocks).toBeCloseTo(res.totalPnlGbp, 6);
    expect(sumDrivers).toBeCloseTo(res.totalPnlGbp, 6);
    expect(res.marketPnlGbp + res.industryPnlGbp + res.macroPnlGbp + res.alphaPnlGbp).toBeCloseTo(
      res.localPnlGbp,
      6,
    );

    // Non-market factor drivers (industry & macro) must expose finite avgBeta values.
    const mktDriver = res.driverRows.find((d) => d.key === "market");
    const indDriver = res.driverRows.find((d) => d.key === "ind_XLK");
    const ratesDriver = res.driverRows.find((d) => d.key === "rates");
    expect(mktDriver?.avgBeta).not.toBeNull();
    expect(Number.isFinite(mktDriver!.avgBeta!)).toBe(true);
    expect(indDriver?.avgBeta).not.toBeNull();
    expect(Number.isFinite(indDriver!.avgBeta!)).toBe(true);
    expect(ratesDriver?.avgBeta).not.toBeNull();
    expect(Number.isFinite(ratesDriver!.avgBeta!)).toBe(true);

    // Each stock row exposes finite industryBeta when regression succeeded.
    expect((nvdaRow as { industryBeta?: number | null }).industryBeta).not.toBeNull();
    expect(Number.isFinite((nvdaRow as { industryBeta?: number | null }).industryBeta!)).toBe(true);
  });

  it("supports SI (Since Inception) window across pnlMath and factorPnlMath", () => {
    expect(parsePnlWindow("si")).toBe("SI");
    expect(parsePnlWindow("inception")).toBe("SI");
    expect(parsePnlWindow("all")).toBe("SI");

    expect(windowStartDate("SI" as never, "2026-12-20", "2025-04-10")).toBe("2025-04-10");
    expect(windowStartDate("SI" as never, "2026-12-20")).toBe("1900-01-01");

    const bars: Bar[] = [
      { date: "2025-04-10", open: 50, high: 50, low: 50, close: 50, volume: null },
      { date: "2026-06-01", open: 80, high: 80, low: 80, close: 80, volume: null },
      { date: "2026-12-19", open: 100, high: 100, low: 100, close: 100, volume: null },
    ];
    const siBase = resolveBaselineBar(bars, "SI" as never, "2026-12-20");
    expect(siBase.startBar?.date).toBe("2025-04-10");
    expect(siBase.truncated).toBe(false);

    const mkBar = (date: string, close: number): Bar => ({ date, open: close, high: close, low: close, close, volume: null });
    const dates: string[] = [];
    const spyBars: Bar[] = [];
    const xlkBars: Bar[] = [];
    const tltBars: Bar[] = [];
    const earlyBars: Bar[] = [];
    const lateBars: Bar[] = [];

    let sPx = 100;
    let xPx = 100;
    let tPx = 100;
    let ePx = 60;
    let lPx = 120;
    for (let i = 0; i < 80; i++) {
      const d = new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10);
      dates.push(d);
      const rs = Math.sin(i * 0.4) * 0.011 + 0.001;
      const rx = Math.cos(i * 0.35) * 0.008;
      const rt = Math.sin(i * 0.25) * 0.005;
      sPx *= 1 + rs;
      xPx *= 1 + rx;
      tPx *= 1 + rt;
      ePx *= 1 + (1.1 * rs + 0.3 * rx + 0.001);
      lPx *= 1 + (0.8 * rs + 0.5 * rx + 0.002);
      spyBars.push(mkBar(d, sPx));
      xlkBars.push(mkBar(d, xPx));
      tltBars.push(mkBar(d, tPx));
      earlyBars.push(mkBar(d, ePx));
      lateBars.push(mkBar(d, lPx));
    }

    const res = computeFactorPnl({
      windowKey: "SI" as never,
      refDateIso: dates[79]!,
      trades: [
        mkTrade({ tradeId: "e_open", securityId: "s_e", symbol: "EARLY", side: "buy", quantity: "50", price: String(earlyBars[5]!.close), tradeDate: dates[5]! }),
        mkTrade({ tradeId: "e_close", securityId: "s_e", symbol: "EARLY", side: "sell", quantity: "50", price: String(earlyBars[35]!.close), tradeDate: dates[35]! }),
        mkTrade({ tradeId: "l_open", securityId: "s_l", symbol: "LATE", side: "buy", quantity: "30", price: String(lateBars[60]!.close), tradeDate: dates[60]! }),
      ],
      posBarsBySecId: { s_e: earlyBars, s_l: lateBars },
      fxBarsByCcy: { USD: { pair: "USDGBP", bars: dates.map((d) => mkBar(d, 0.8)) } },
      factorSeries: {
        SPY: spyBars.map((b) => ({ date: b.date, close: b.close })),
        XLK: xlkBars.map((b) => ({ date: b.date, close: b.close })),
        TLT: tltBars.map((b) => ({ date: b.date, close: b.close })),
      },
      sectorBySymbol: { EARLY: "Technology", LATE: "Technology" },
      navGbp: 50_000,
      marketProxy: "SPY",
      enabledMacros: ["rates"],
    });

    expect(res.fromDate).toBe(dates[5]);
    expect(res.stockRows.find((r) => r.symbol === "EARLY")?.closed).toBe(true);
    expect(res.stockRows.find((r) => r.symbol === "LATE")?.closed).toBe(false);
    expect(res.marketPnlGbp + res.industryPnlGbp + res.macroPnlGbp + res.alphaPnlGbp).toBeCloseTo(res.localPnlGbp, 6);
    expect(res.localPnlGbp + res.fxPnlGbp + res.crossPnlGbp).toBeCloseTo(res.totalPnlGbp, 6);
    expect(res.driverRows.find((d) => d.key === "market")?.avgBeta).not.toBeNull();
    expect(res.driverRows.find((d) => d.key === "ind_XLK")?.avgBeta).not.toBeNull();
    expect(res.driverRows.find((d) => d.key === "rates")?.avgBeta).not.toBeNull();

    // Every driver exposes a cumulative GBP P&L curve whose final point reconciles to pnlGbp.
    for (const d of res.driverRows) {
      const curve = res.driverCumulativeByKey[d.key];
      expect(curve).toBeDefined();
      expect(curve!.length).toBe(res.observations);
      expect(curve![curve!.length - 1]!.pnlGbp).toBeCloseTo(d.pnlGbp, 6);
    }
  });

  it("includes closed positions held during window in pnlMath, excludes earlier exits, and supports CUSTOM dates", () => {
    expect(parsePnlWindow("custom")).toBe("CUSTOM");

    const tOpen = mkTrade({
      tradeId: "c1",
      securityId: "s_closed",
      symbol: "OLDX",
      side: "buy",
      quantity: "10",
      price: "100",
      fxRate: "0.8",
      tradeDate: "2026-10-05",
    });
    const tClose = mkTrade({
      tradeId: "c2",
      securityId: "s_closed",
      symbol: "OLDX",
      side: "sell",
      quantity: "10",
      price: "120",
      fxRate: "0.85",
      tradeDate: "2026-10-20",
    });
    const tFuture = mkTrade({
      tradeId: "c3",
      securityId: "s_closed",
      symbol: "OLDX",
      side: "buy",
      quantity: "5",
      price: "150",
      fxRate: "0.85",
      tradeDate: "2026-11-10",
    });

    // Window Oct 1..Oct 31 captures open + close, ignores Nov 10 future trade.
    const inWin = resolveTradeAdjustedBaseline({
      trades: [tOpen, tClose, tFuture],
      currency: "USD",
      baselineDate: "2026-09-30",
      windowStartIso: "2026-10-01",
      windowEndIso: "2026-10-31",
      windowP0: 95,
      windowFx0: 0.78,
    });
    expect(inWin.wasHeldInWindow).toBe(true);
    expect(inWin.closedInWindow).toBe(true);
    expect(inWin.closingQty).toBe(0);
    expect(inWin.closedDate).toBe("2026-10-20");
    expect(inWin.heldSide).toBe("LONG");
    expect(inWin.closedCostBasisGbp).toBeCloseTo(800, 10);

    const decomp = computePnlDecomposition([
      {
        securityId: "s_closed",
        symbol: "OLDX",
        exchange: "XNAS",
        listingId: "XNAS:OLDX",
        name: "Old Co",
        assetClass: "Equity",
        currency: "USD",
        quantity: inWin.closingQty,
        p0: inWin.effectiveP0,
        p1: 120,
        fx0ToGbp: inWin.effectiveFx0,
        fx1ToGbp: 0.85,
        sector: "Technology",
        closed: inWin.closedInWindow,
        closedDate: inWin.closedDate,
        heldSide: inWin.heldSide,
        closedCostBasisGbp: inWin.closedCostBasisGbp,
        extraLocalPnlGbp: inWin.intraWindowLocalPnlGbp,
        extraFxPnlGbp: inWin.intraWindowFxPnlGbp,
        extraCrossPnlGbp: inWin.intraWindowCrossPnlGbp,
      },
    ]);
    // 10*(120*0.85 - 100*0.8) = 10*(102 - 80) = £220.
    expect(decomp.rows).toHaveLength(1);
    expect(decomp.rows[0]!.closed).toBe(true);
    expect(decomp.rows[0]!.marketValueGbp).toBe(0);
    expect(decomp.totalPnlGbp).toBeCloseTo(220, 10);
    expect(decomp.residualGbp).toBeCloseTo(0, 10);
    expect(decomp.byCurrency[0]!.currency).toBe("USD");
    expect(decomp.bySector[0]!.sector).toBe("Technology");

    // Window starting Nov 1 (after close, before Nov 10) excludes the earlier closed trade.
    const afterClose = resolveTradeAdjustedBaseline({
      trades: [tOpen, tClose, tFuture],
      currency: "USD",
      baselineDate: "2026-10-31",
      windowStartIso: "2026-11-01",
      windowEndIso: "2026-11-05",
      windowP0: 120,
      windowFx0: 0.85,
    });
    expect(afterClose.wasHeldInWindow).toBe(false);

    // resolveBaselineBar honours CUSTOM start and end dates (and normalises reversed dates).
    const bars: Bar[] = [
      { date: "2026-09-30", open: 10, high: 10, low: 10, close: 90, volume: null },
      { date: "2026-10-05", open: 10, high: 10, low: 10, close: 100, volume: null },
      { date: "2026-10-20", open: 10, high: 10, low: 10, close: 120, volume: null },
      { date: "2026-11-15", open: 10, high: 10, low: 10, close: 150, volume: null },
    ];
    const customBase = resolveBaselineBar(bars, "CUSTOM", "2026-12-01", "2026-10-20", "2026-10-01");
    expect(customBase.startBar?.date).toBe("2026-09-30");
    expect(customBase.endBar?.date).toBe("2026-10-20");
    expect(customBase.truncated).toBe(false);
  });
});
