import { describe, expect, it } from "vitest";
import type { Bar } from "@shared/api";
import {
  aggregateBySector,
  computePnlDecomposition,
  decomposeHoldingPnl,
  fixedFxToGbp,
  gbpPerUnitFromPair,
  parsePnlWindow,
  resolveBaselineBar,
  windowStartDate,
} from "../pnlMath";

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
});
