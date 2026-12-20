import { describe, expect, it } from "vitest";
import type { PortfolioValuation } from "@shared/portfolio/valuation";
import {
  buildHtmlTearsheet,
  buildMarkdownTearsheet,
  buildMonthlyReturnMatrix,
  buildTearsheetData,
  computeCurveRiskStats,
  escapeHtml,
  parseReportPeriod,
  sliceCurveByPeriod,
} from "../reportBuilder";
import type { CurvePoint } from "../types";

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

  it("slices curves by MTD, QTD, YTD, and ALL preserving prior anchor close", () => {
    expect(parseReportPeriod("mtd")).toBe("MTD");
    expect(parseReportPeriod("bogus")).toBe("YTD");

    const mtd = sliceCurveByPeriod(SAMPLE_CURVE, "MTD", "2026-03-10");
    expect(mtd.map((p) => p.date)).toEqual(["2026-02-28", "2026-03-10"]);

    const ytd = sliceCurveByPeriod(SAMPLE_CURVE, "YTD", "2026-03-10");
    expect(ytd[0]?.date).toBe("2025-12-31");
    expect(ytd[ytd.length - 1]?.date).toBe("2026-03-10");

    const all = sliceCurveByPeriod(SAMPLE_CURVE, "ALL");
    expect(all).toHaveLength(SAMPLE_CURVE.length);
  });

  it("computes curve return, benchmark active return, vol, sharpe, and max drawdown", () => {
    const stats = computeCurveRiskStats(SAMPLE_CURVE);
    expect(stats.periodReturnPct).toBeCloseTo(12, 4);
    expect(stats.benchmarkReturnPct).toBeCloseTo(6, 4);
    expect(stats.activeReturnPct).toBeCloseTo(6, 4);
    expect(stats.maxDrawdownPct).toBeCloseTo(-2.0, 4);
    expect(stats.annualisedVolPct).toBeGreaterThan(0);
    expect(stats.sharpe).toBeGreaterThan(0);
  });

  it("generates structured Markdown tearsheet export", () => {
    const data = buildTearsheetData({
      fundName: "Claudia Global Fund",
      strategy: "Long/Short Equity",
      baseCurrency: "GBP",
      benchmarkSymbol: "SPY",
      period: "YTD",
      valuation: makeValuation(),
      rawCurve: SAMPLE_CURVE,
      sectorBySymbol: { NVDA: "Semiconductors", ACME: "Industrials" },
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
    expect(md).toContain("# Claudia Global Fund — Tearsheet (YTD)");
    expect(md).toContain("## Summary Metrics");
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
    expect(html).not.toContain("<b onmouseover=");
    expect(html).toContain("&lt;script&gt;window.pwn=1&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;");
    expect(html).toContain("NVIDIA &lt;Corp&gt; &amp; Co");
    expect(html).toContain("ACME &quot;Short&quot; Ltd");
  });
});
