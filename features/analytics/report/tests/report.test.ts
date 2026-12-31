import { describe, expect, it } from "vitest";
import type { Bar } from "@shared/api";
import type { PortfolioValuation } from "@shared/portfolio/valuation";
import reportManifest from "../manifest";
import {
  buildHtmlTearsheet,
  buildMarkdownTearsheet,
  buildMonthlyReturnMatrix,
  buildTearsheetData,
  buildTearsheetFactors,
  buildWeeklyInvestorReportData,
  buildWeeklyMarkdown,
  computeCurveRiskStats,
  computeHoldingPeriodMoves,
  computeVar10d,
  escapeHtml,
  parseReportPeriod,
  sliceCurveByPeriod,
} from "../reportBuilder";
import type { CurvePoint, TearsheetFactors } from "../types";

function makeValuation(): PortfolioValuation {
  return {
    startingCapitalGbp: 100_000,
    totalNavGbp: 112_000,
    freeCashGbp: 20_000,
    shortProceedsGbp: 15_000,
    foreignCashGbp: 5_000,
    longMarketValueGbp: 102_000,
    shortMarketValueGbp: -15_000,
    grossExposureGbp: 117_000,
    grossExposurePct: 104.46,
    netExposureGbp: 87_000,
    netExposurePct: 77.68,
    totalRealisedPnlGbp: 2_000,
    totalUnrealisedPnlGbp: 10_000,
    totalPnlGbp: 12_000,
    totalReturnGbp: 12_000,
    totalReturnPct: 12,
    cashAllocPctOfCapital: 20,
    openPositions: [
      {
        securityId: "sec_nvda",
        symbol: "NVDA",
        exchange: "XNAS",
        name: "NVIDIA <Corp> & Co",
        currency: "USD",
        isCash: false,
        quantity: 500,
        side: "LONG",
        avgCostLocal: 100,
        avgCostGbp: 80,
        totalCostGbp: 40_000,
        livePriceLocal: 120,
        livePriceSource: "yahoo",
        liveFxToGbp: 0.8,
        marketValueGbp: 48_000,
        weightNavPct: 42.86,
        unrealisedPnlGbp: 8_000,
        unrealisedPnlPct: 20,
        realisedPnlGbp: 0,
        totalPnlGbp: 8_000,
        localReturnPct: 20,
        fxImpactPct: 0,
        totalGbpReturnPct: 20,
      },
      {
        securityId: "sec_acme",
        symbol: "ACME",
        exchange: "XNYS",
        name: 'ACME "Short" Ltd',
        currency: "GBP",
        isCash: false,
        quantity: -200,
        side: "SHORT",
        avgCostLocal: 80,
        avgCostGbp: 80,
        totalCostGbp: -16_000,
        livePriceLocal: 75,
        livePriceSource: "yahoo",
        liveFxToGbp: 1,
        marketValueGbp: -15_000,
        weightNavPct: -13.39,
        unrealisedPnlGbp: 1_000,
        unrealisedPnlPct: 6.25,
        realisedPnlGbp: 0,
        totalPnlGbp: 1_000,
        localReturnPct: 6.25,
        fxImpactPct: 0,
        totalGbpReturnPct: 6.25,
      },
    ],
    closedPositions: [],
    cashPositions: [],
    allOpenPositions: [],
    currencyBreakdown: [
      { currency: "USD", valueGbp: 53_000, weightNavPct: 47.32 },
      { currency: "GBP", valueGbp: 59_000, weightNavPct: 52.68 },
    ],
  };
}

const SAMPLE_CURVE: CurvePoint[] = [
  { date: "2025-11-15", nav: 100_000, benchmark: 500 },
  { date: "2025-11-30", nav: 102_000, benchmark: 505 }, // Nov 2025: +2.0%
  { date: "2025-12-31", nav: 105_060, benchmark: 515 }, // Dec 2025: +3.0%
  { date: "2026-01-31", nav: 102_958.8, benchmark: 510 }, // Jan 2026: -2.0%
  { date: "2026-02-28", nav: 108_106.74, benchmark: 525 }, // Feb 2026: +5.0%
  { date: "2026-03-10", nav: 112_000, benchmark: 530 }, // Mar 2026: +3.6013%
];

describe("reportBuilder", () => {
  it("builds accurate compounded monthly return matrix across year boundaries", () => {
    const matrix = buildMonthlyReturnMatrix(SAMPLE_CURVE);
    expect(matrix.map((y) => y.year)).toEqual([2026, 2025]);

    const y2025 = matrix.find((y) => y.year === 2025)!;
    expect(y2025.months[10]).toBeCloseTo(2.0, 4); // Nov
    expect(y2025.months[11]).toBeCloseTo(3.0, 4); // Dec
    expect(y2025.months[0]).toBeNull();
    expect(y2025.ytdPct).toBeCloseTo(5.06, 4);

    const y2026 = matrix.find((y) => y.year === 2026)!;
    expect(y2026.months[0]).toBeCloseTo(-2.0, 4); // Jan
    expect(y2026.months[1]).toBeCloseTo(5.0, 4); // Feb
    expect(y2026.months[2]).toBeCloseTo(((112_000 - 108_106.74) / 108_106.74) * 100, 3); // Mar
    expect(y2026.ytdPct).toBeCloseTo(((112_000 - 105_060) / 105_060) * 100, 3);
  });

  it("slices curves by 1W, MTD, QTD, YTD, and ALL preserving prior anchor close", () => {
    expect(parseReportPeriod("1w")).toBe("1W");
    expect(parseReportPeriod("mtd")).toBe("MTD");
    expect(parseReportPeriod("bogus")).toBe("YTD");

    const w1Curve: CurvePoint[] = [
      { date: "2026-03-02", nav: 100_000, benchmark: 500 },
      { date: "2026-03-05", nav: 101_000, benchmark: 502 },
      { date: "2026-03-09", nav: 102_000, benchmark: 504 },
      { date: "2026-03-10", nav: 103_000, benchmark: 505 },
    ];
    // 2026-03-10 - 7 days = 2026-03-03 -> keeps 2026-03-02 as prior anchor close.
    const w1 = sliceCurveByPeriod(w1Curve, "1W", "2026-03-10");
    expect(w1.map((p) => p.date)).toEqual(["2026-03-02", "2026-03-05", "2026-03-09", "2026-03-10"]);

    const mtd = sliceCurveByPeriod(SAMPLE_CURVE, "MTD", "2026-03-10");
    expect(mtd.map((p) => p.date)).toEqual(["2026-02-28", "2026-03-10"]);

    const ytd = sliceCurveByPeriod(SAMPLE_CURVE, "YTD", "2026-03-10");
    expect(ytd[0]?.date).toBe("2025-12-31");
    expect(ytd[ytd.length - 1]?.date).toBe("2026-03-10");

    const all = sliceCurveByPeriod(SAMPLE_CURVE, "ALL");
    expect(all).toHaveLength(SAMPLE_CURVE.length);
  });

  it("computes curve return, benchmark active return, vol, sharpe, max drawdown, and 10D VaR %", () => {
    const stats = computeCurveRiskStats(SAMPLE_CURVE);
    expect(stats.periodReturnPct).toBeCloseTo(12, 4);
    expect(stats.benchmarkReturnPct).toBeCloseTo(6, 4);
    expect(stats.activeReturnPct).toBeCloseTo(6, 4);
    expect(stats.maxDrawdownPct).toBeCloseTo(-2.0, 4);
    expect(stats.annualisedVolPct).toBeGreaterThan(0);
    expect(stats.sharpe).toBeGreaterThan(0);
    // Parametric fallback (< 20 obs): 99% VaR > 95% VaR > 0.
    expect(stats.var10d95Pct).toBeGreaterThan(0);
    expect(stats.var10d99Pct).toBeGreaterThan(stats.var10d95Pct!);

    // Historical VaR (>= 20 obs) scales 1D quantile loss by sqrt(10).
    const obs = Array.from({ length: 100 }, (_, i) => -0.05 + i * 0.001); // -5.0% to +4.9%
    const hist = computeVar10d(obs);
    // 5th percentile of linear ramp [-0.05, 0.049] at idx 0.05*99=4.95 -> -0.04505 -> 4.505% * sqrt(10)
    expect(hist.var10d95Pct).toBeCloseTo(0.04505 * Math.sqrt(10) * 100, 4);
    // 1st percentile at idx 0.99 -> -0.04901 -> 4.901% * sqrt(10)
    expect(hist.var10d99Pct).toBeCloseTo(0.04901 * Math.sqrt(10) * 100, 4);
    expect(computeVar10d([0.01])).toEqual({ var10d95Pct: null, var10d99Pct: null });
  });

  it("computes condensed holding period moves with GBX scaling and multi-factor exposures", () => {
    const val = makeValuation();
    val.openPositions.push({
      securityId: "sec_azn",
      symbol: "AZN",
      exchange: "XLON",
      name: "AstraZeneca",
      currency: "GBX",
      isCash: false,
      quantity: 100,
      side: "LONG",
      avgCostLocal: 1000,
      avgCostGbp: 10,
      totalCostGbp: 1_000,
      livePriceLocal: 1100,
      livePriceSource: "yahoo",
      liveFxToGbp: 0.01,
      marketValueGbp: 1_100,
      weightNavPct: 0.98,
      unrealisedPnlGbp: 100,
      unrealisedPnlPct: 10,
      realisedPnlGbp: 0,
      totalPnlGbp: 100,
      localReturnPct: 10,
      fxImpactPct: 0,
      totalGbpReturnPct: 10,
    });

    const mkBar = (date: string, close: number): Bar => ({ date, open: close, high: close, low: close, close, volume: null });
    const moves = computeHoldingPeriodMoves({
      positions: val.openPositions,
      navGbp: val.totalNavGbp,
      period: "1W",
      refDateIso: "2026-03-10",
      posBarsBySecId: {
        sec_nvda: [mkBar("2026-03-02", 100), mkBar("2026-03-09", 120)],
        sec_acme: [mkBar("2026-03-02", 80), mkBar("2026-03-09", 75)],
        sec_azn: [mkBar("2026-03-02", 1000), mkBar("2026-03-09", 1100)],
      },
      fxBarsByCcy: {
        USD: { pair: "GBPUSD", bars: [mkBar("2026-03-02", 1.25), mkBar("2026-03-09", 1.25)] },
      },
    });
    expect(moves.map((m) => m.symbol)).toEqual(["NVDA", "ACME", "AZN"]);
    const azn = moves.find((m) => m.symbol === "AZN")!;
    expect(azn.periodMovePct).toBeCloseTo(10, 4);
    expect(azn.periodPnlGbp).toBeCloseTo(100, 4); // 100 * (1100-1000) * 0.01 = £100
    expect(azn.fxPnlGbp).toBeCloseTo(0, 4);
    expect(azn.contribBps).toBeCloseTo((100 / 112_000) * 10_000, 4);

    // Deterministic synthetic series for factor model integration check.
    const dates = Array.from({ length: 40 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 0, 2 + i));
      return d.toISOString().slice(0, 10);
    });
    const mkSeries = (fn: (i: number) => number): Bar[] => {
      let px = 100;
      return dates.map((d, i) => {
        if (i > 0) px *= 1 + fn(i);
        return mkBar(d, px);
      });
    };
    const spyBars = mkSeries((i) => 0.01 * Math.sin(i * 0.7));
    const xlkBars = mkSeries((i) => 0.01 * Math.sin(i * 0.7) + 0.008 * Math.cos(i * 1.3));
    const tltBars = mkSeries((i) => 0.006 * Math.sin(i * 2.1 + 0.5));
    const nvdaBars = mkSeries((i) => 0.012 * Math.sin(i * 0.7) + 0.005 * Math.cos(i * 1.3) + 0.002 * Math.sin(i * 2.1 + 0.5));

    const factors = buildTearsheetFactors({
      positions: [val.openPositions[0]!],
      sectorBySymbol: { NVDA: "Technology" },
      posBarsBySecId: { sec_nvda: nvdaBars },
      factorBarsBySymbol: { SPY: spyBars, XLK: xlkBars, TLT: tltBars },
      navGbp: val.totalNavGbp,
      benchmarkSymbol: "SPY",
    });
    expect(factors).not.toBeNull();
    expect(factors!.marketProxy).toBe("SPY");
    expect(factors!.r2).toBeGreaterThan(0.5);
    expect(factors!.systematicPct + factors!.idioPct).toBeCloseTo(100, 4);
  });

  it("generates structured Markdown tearsheet export including VaR, moves, and factors", () => {
    const factors: TearsheetFactors = {
      marketProxy: "SPY",
      marketBeta: 1.15,
      industryBetas: [{ etf: "XLK", sector: "Technology", beta: 0.42 }],
      ratesBeta: -0.25,
      r2: 0.68,
      systematicPct: 68,
      idioPct: 32,
    };
    const data = buildTearsheetData({
      fundName: "Claudia Global Fund",
      strategy: "Long/Short Equity",
      baseCurrency: "GBP",
      benchmarkSymbol: "SPY",
      period: "1W",
      valuation: makeValuation(),
      rawCurve: SAMPLE_CURVE,
      sectorBySymbol: { NVDA: "Semiconductors", ACME: "Industrials" },
      holdingMoves: [
        {
          symbol: "NVDA",
          name: "NVIDIA",
          currency: "USD",
          side: "LONG",
          weightNavPct: 42.86,
          startPrice: 100,
          endPrice: 120,
          periodMovePct: 20,
          localPnlGbp: 8000,
          fxPnlGbp: 0,
          periodPnlGbp: 8000,
          contribBps: 714.3,
        },
      ],
      factors,
      commentary: {
        noteId: "ntd_1",
        title: "Q1 Review",
        body: "Strong alpha from semis.",
        updatedAt: "2026-03-10T12:00:00Z",
        author: "PM",
      },
      generatedAtIso: "2026-03-10T15:00:00Z",
    });

    const md = buildMarkdownTearsheet(data);
    expect(md).toContain("# Claudia Global Fund — Tearsheet (1W)");
    expect(md).toContain("## Summary Metrics");
    expect(md).toContain("| 10D VaR (95%) |");
    expect(md).toContain("| 10D VaR (99%) |");
    expect(md).toContain("## Period P&L & Holding Moves (1W)");
    expect(md).toContain("714.3");
    expect(md).toContain("## Multi-Factor Exposures");
    expect(md).toContain("Industry XLK (Technology)");
    expect(md).toContain("## Monthly Returns (%)");
    expect(md).toContain("## Top Long Holdings");
    expect(md).toContain("NVDA");
    expect(md).toContain("## Top Short Holdings");
    expect(md).toContain("ACME");
    expect(md).toContain("## PM Commentary — Q1 Review");
    expect(md).toContain("Strong alpha from semis.");
  });

  it("strictly escapes all HTML entities in printable HTML export to prevent XSS", () => {
    expect(escapeHtml(`<script>alert("x" & 'y')</script>`)).toBe(
      "&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;",
    );

    const xssPayload = `<img src=x onerror="alert('xss')">`;
    const data = buildTearsheetData({
      fundName: `Fund ${xssPayload}`,
      strategy: `Strategy <script>evil()</script>`,
      baseCurrency: "GBP",
      benchmarkSymbol: `SPY<b onmouseover="x">`,
      period: "YTD",
      valuation: makeValuation(),
      rawCurve: SAMPLE_CURVE,
      sectorBySymbol: { NVDA: `<svg onload=alert(1)>` },
      holdingMoves: [
        {
          symbol: `BAD<script>`,
          name: "Bad",
          currency: "GBP",
          side: "LONG",
          weightNavPct: 1,
          startPrice: 10,
          endPrice: 11,
          periodMovePct: 10,
          localPnlGbp: 100,
          fxPnlGbp: 0,
          periodPnlGbp: 100,
          contribBps: 8.9,
        },
      ],
      factors: {
        marketProxy: `SPY<svg>`,
        marketBeta: 1.0,
        industryBetas: [{ etf: `XLK<b>`, sector: `Tech<script>`, beta: 0.3 }],
        ratesBeta: -0.1,
        r2: 0.5,
        systematicPct: 50,
        idioPct: 50,
      },
      commentary: {
        noteId: "ntd_xss",
        title: `Title ${xssPayload}`,
        body: `Body <script>window.pwn=1</script> & "quotes" 'single'`,
        updatedAt: "2026-03-10T12:00:00Z",
        author: `PM<b>`,
      },
      generatedAtIso: "2026-03-10T15:00:00Z",
    });

    const html = buildHtmlTearsheet(data);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<svg onload=");
    expect(html).not.toContain("<svg>");
    expect(html).not.toContain("<b onmouseover=");
    expect(html).toContain("&lt;script&gt;window.pwn=1&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;");
    expect(html).toContain("BAD&lt;script&gt;");
    expect(html).toContain("Industry XLK&lt;b&gt; (Tech&lt;script&gt;)");
    expect(html).toContain("NVIDIA &lt;Corp&gt; &amp; Co");
    expect(html).toContain("ACME &quot;Short&quot; Ltd");
    expect(html).toContain("10D VaR (95 / 99)");
  });

  it("uses entry price and FX for holding period moves when a position was opened inside the period", () => {
    const val = makeValuation();
    const mkBar = (date: string, close: number): Bar => ({ date, open: close, high: close, low: close, close, volume: null });
    const moves = computeHoldingPeriodMoves({
      positions: [val.openPositions[0]!], // NVDA: 500 shares, live 120 USD, live fx 0.8
      navGbp: val.totalNavGbp,
      period: "YTD",
      refDateIso: "2026-03-10",
      posBarsBySecId: {
        sec_nvda: [mkBar("2025-12-31", 80), mkBar("2026-03-09", 120)],
      },
      fxBarsByCcy: {
        USD: { pair: "USDGBP", bars: [mkBar("2025-12-31", 0.75), mkBar("2026-03-09", 0.8)] },
      },
      trades: [
        {
          tradeId: "t_nvda",
          securityId: "sec_nvda",
          symbol: "NVDA",
          exchange: "XNAS",
          name: "NVIDIA",
          currency: "USD",
          side: "buy",
          quantity: "500",
          price: "110",
          fees: "0",
          tradeDate: "2026-03-05",
          settleDate: "2026-03-07",
          status: "booked",
          supersedes: null,
          note: null,
          fxRate: "0.8",
          settlementCurrency: "GBP",
          sizingMode: "shares",
          execPriceSource: "test",
          linkedTradeId: null,
          createdBy: "JF",
          createdAt: "2026-03-05T12:00:00Z",
          version: 1,
        },
      ],
    });
    expect(moves).toHaveLength(1);
    expect(moves[0]!.startPrice).toBeCloseTo(110, 4);
    // 500 * (120 - 110) * 0.8 = £4,000 (NOT from 2025-12-31 price of 80)
    expect(moves[0]!.periodPnlGbp).toBeCloseTo(4_000, 4);
    expect(moves[0]!.localPnlGbp).toBeCloseTo(4_000, 4);
    expect(moves[0]!.fxPnlGbp).toBeCloseTo(0, 4);
  });

  it("computes weekly investor report data filtering trades in window and CAPM alpha", () => {
    const val = makeValuation();
    const curve: CurvePoint[] = [
      { date: "2026-03-01", nav: 100_000, benchmark: 500 },
      { date: "2026-03-02", nav: 102_000, benchmark: 504 },
      { date: "2026-03-03", nav: 103_000, benchmark: 506 },
      { date: "2026-03-04", nav: 105_000, benchmark: 510 },
      { date: "2026-03-06", nav: 108_000, benchmark: 512 },
      { date: "2026-03-09", nav: 112_000, benchmark: 515 },
    ];
    const weekly = buildWeeklyInvestorReportData({
      fundName: "Claudia Fund",
      strategy: "Long/Short",
      baseCurrency: "GBP",
      benchmarkSymbol: "SPY",
      fromDate: "2026-03-04",
      toDate: "2026-03-10",
      valuation: val,
      rawCurve: curve,
      trades: [
        {
          tradeId: "t_old",
          securityId: "sec_nvda",
          symbol: "NVDA",
          exchange: "XNAS",
          name: "NVIDIA",
          currency: "USD",
          side: "buy",
          quantity: "10",
          price: "100",
          fees: "1",
          tradeDate: "2026-02-15",
          settleDate: "2026-02-17",
          status: "booked",
          supersedes: null,
          note: "Old trade",
          fxRate: "0.8",
          settlementCurrency: "GBP",
          sizingMode: "shares",
          execPriceSource: "test",
          linkedTradeId: null,
          createdBy: "JF",
          createdAt: "2026-02-15T12:00:00Z",
          version: 1,
        },
        {
          tradeId: "t_week",
          securityId: "sec_nvda",
          symbol: "NVDA",
          exchange: "XNAS",
          name: "NVIDIA",
          currency: "USD",
          side: "buy",
          quantity: "100",
          price: "110",
          fees: "5",
          tradeDate: "2026-03-05",
          settleDate: "2026-03-07",
          status: "booked",
          supersedes: null,
          note: "Added on dip",
          fxRate: "0.8",
          settlementCurrency: "GBP",
          sizingMode: "shares",
          execPriceSource: "test",
          linkedTradeId: null,
          createdBy: "JF",
          createdAt: "2026-03-05T12:00:00Z",
          version: 1,
        },
      ],
      commentaryText: "Strong week for semis.",
    });

    expect(weekly.activity.tradeCount).toBe(1);
    expect(weekly.trades[0]!.symbol).toBe("NVDA");
    expect(weekly.activity.buyNotionalGbp).toBeCloseTo(8_800, 2); // 100 * 110 * 0.8
    expect(weekly.activity.totalFeesGbp).toBeCloseTo(4, 2); // 5 * 0.8
    expect(weekly.currentSharpe).not.toBeNull();
    expect(weekly.currentAlphaAnnPct).not.toBeNull();
    expect(weekly.overallReturnPct).toBeCloseTo(12, 4);
    expect(weekly.historicalCurve).toHaveLength(curve.length);
    expect(weekly.curve.length).toBeLessThan(weekly.historicalCurve.length);
    const md = buildWeeklyMarkdown(weekly);
    expect(md).toContain("Weekly Investor Report");
    expect(md).toContain("Added on dip");
    expect(md).toContain("Strong week for semis.");
  });

  it("registers both TEARSHEET and WEEKLY subpages on the REPORT manifest", () => {
    expect(Object.hasOwn(reportManifest.subpages, "")).toBe(true);
    expect(Object.hasOwn(reportManifest.subpages, "TEARSHEET")).toBe(true);
    expect(Object.hasOwn(reportManifest.subpages, "WEEKLY")).toBe(true);
  });
});
