// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { FaPeriod, FundamentalsResponse } from "@shared/api";
import {
  isLikelyUsSymbol,
  parseActivistFilings,
  parseInstitutionalHoldings,
  parseShortInterest,
  parseYahooInstitutionalHoldings,
  parseYahooShortInterest,
} from "../ownData";
import {
  computeCapAllocFromFundamentals,
  concentrationMetrics,
  parseNasdaqNumber,
  shortInterestChangePct,
} from "../ownMath";
import type { InstHolder, ShortInterestRow } from "../types";

function makePeriod(year: number, values: FaPeriod["values"]): FaPeriod {
  return {
    label: `FY${year}`,
    fiscalYear: year,
    fiscalQuarter: null,
    start: `${year}-01-01`,
    end: `${year}-12-31`,
    form: "10-K",
    filed: `${year + 1}-02-15`,
    values,
  };
}

function makeFa(annual: FaPeriod[]): FundamentalsResponse {
  return {
    listingId: "XNAS:TEST",
    cik: "0000000001",
    entityName: "Test Corp",
    currency: "USD",
    taxonomy: "us-gaap",
    tags: {},
    annual,
    quarterly: [],
    sharesOutstanding: null,
    latestFiling: null,
    builtAt: "2026-01-01T00:00:00Z",
    stale: false,
    reason: null,
  };
}

describe("parseNasdaqNumber", () => {
  it("parses currency, percentages, commas, parentheses, and scale suffixes", () => {
    expect(parseNasdaqNumber("$1,234.56")).toBeCloseTo(1234.56);
    expect(parseNasdaqNumber("(42.5%)")).toBeCloseTo(-42.5);
    expect(parseNasdaqNumber("12.3M")).toBeCloseTo(12_300_000);
    expect(parseNasdaqNumber("$2.5B")).toBeCloseTo(2_500_000_000);
    expect(parseNasdaqNumber("4.2K")).toBeCloseTo(4_200);
    expect(parseNasdaqNumber("--")).toBeNull();
    expect(parseNasdaqNumber("N/A")).toBeNull();
    expect(parseNasdaqNumber("")).toBeNull();
    expect(parseNasdaqNumber(null)).toBeNull();
    expect(parseNasdaqNumber(undefined)).toBeNull();
  });
});

describe("concentrationMetrics", () => {
  it("returns empty metrics for no holders", () => {
    expect(concentrationMetrics([])).toEqual({ top5Pct: null, top10Pct: null, netChangeShares: 0 });
  });

  it("computes top 5, top 10 pct and aggregate share change", () => {
    const holders: InstHolder[] = Array.from({ length: 12 }, (_, i) => ({
      ownerName: `Holder ${i + 1}`,
      date: "2026-09-30",
      sharesHeld: 1000 - i * 50,
      sharesChange: i % 2 === 0 ? 100 : -40,
      sharesChangePct: null,
      marketValue: (12 - i) * 1_000_000,
      pctOfShares: 12 - i,
      cik: null,
      url: null,
    }));

    const out = concentrationMetrics(holders);
    // Top 5: 12 + 11 + 10 + 9 + 8 = 50
    expect(out.top5Pct).toBeCloseTo(50);
    // Top 10: 12..3 = 75
    expect(out.top10Pct).toBeCloseTo(75);
    // 6 * (100 - 40) = 360
    expect(out.netChangeShares).toBe(360);
  });

  it("returns null percentages when holders lack pctOfShares", () => {
    const holders: InstHolder[] = [
      {
        ownerName: "A",
        date: null,
        sharesHeld: 100,
        sharesChange: 10,
        sharesChangePct: null,
        marketValue: 5000,
        pctOfShares: null,
        cik: null,
        url: null,
      },
    ];
    expect(concentrationMetrics(holders)).toEqual({ top5Pct: null, top10Pct: null, netChangeShares: 10 });
  });
});

describe("shortInterestChangePct", () => {
  it("computes percentage change between newest two valid entries", () => {
    const rows: ShortInterestRow[] = [
      { settlementDate: "11/29/2026", interest: 120_000, avgDailyShareVolume: 10_000, daysToCover: 12 },
      { settlementDate: "11/15/2026", interest: 100_000, avgDailyShareVolume: 10_000, daysToCover: 10 },
    ];
    expect(shortInterestChangePct(rows)).toBeCloseTo(20);
  });

  it("returns null with fewer than two valid observations or zero prior", () => {
    expect(shortInterestChangePct([])).toBeNull();
    expect(
      shortInterestChangePct([
        { settlementDate: "11/29/2026", interest: 100, avgDailyShareVolume: 10, daysToCover: 10 },
        { settlementDate: "11/15/2026", interest: 0, avgDailyShareVolume: 10, daysToCover: 0 },
      ]),
    ).toBeNull();
  });
});

describe("computeCapAllocFromFundamentals", () => {
  it("handles null or empty fundamentals", () => {
    const res = computeCapAllocFromFundamentals(null);
    expect(res.years).toEqual([]);
    expect(res.totalFcf).toBeNull();
    expect(res.incrementalRoic3Y).toBeNull();
  });

  it("computes OCF, Capex, FCF, estimated dividends, ratios, and 3Y/5Y incremental ROIC", () => {
    const periods: FaPeriod[] = [0, 1, 2, 3, 4, 5].map((i) =>
      makePeriod(2020 + i, {
        revenue: 1000 + i * 200,
        operatingIncome: 100 + i * 50,
        netIncome: 80 + i * 40,
        operatingCashFlow: 200 + i * 40,
        capex: -(50 + i * 10),
        dividendsPerShare: 0.5,
        dilutedShares: 100 - i * 2,
        equity: 500 + i * 100,
        longTermDebt: 200,
        cash: 100,
      }),
    );

    const summary = computeCapAllocFromFundamentals(makeFa(periods));
    expect(summary.years).toHaveLength(6);
    expect(summary.hasEstimatedLines).toBe(true);
    // OCF sum: 200+240+280+320+360+400 = 1800
    expect(summary.totalOcf).toBe(1800);
    // Capex sum: 50+60+70+80+90+100 = 450
    expect(summary.totalCapex).toBe(450);
    // FCF sum: 1350
    expect(summary.totalFcf).toBe(1350);
    expect(summary.fcfReinvestmentPct).toBeCloseTo(450 / 1800);
    // 3Y incr ROIC: (2025 EBIT 350 - 2022 EBIT 200) * 0.79 / (2025 IC 1100 - 2022 IC 800) = 150 * 0.79 / 300 = 0.395
    expect(summary.incrementalRoic3Y).toBeCloseTo(0.395);
    // 5Y incr ROIC: (2025 EBIT 350 - 2020 EBIT 100) * 0.79 / (2025 IC 1100 - 2020 IC 600) = 250 * 0.79 / 500 = 0.395
    expect(summary.incrementalRoic5Y).toBeCloseTo(0.395);
    expect(summary.avgShareChangePct).toBeLessThan(0);
  });
});

describe("ownData parsers", () => {
  it("detects US vs non-US symbols", () => {
    expect(isLikelyUsSymbol("NVDA")).toBe(true);
    expect(isLikelyUsSymbol("BRK.B")).toBe(true);
    expect(isLikelyUsSymbol("XNAS:AAPL")).toBe(true);
    expect(isLikelyUsSymbol("AZN.L")).toBe(false);
    expect(isLikelyUsSymbol("XLON:AZN")).toBe(false);
    expect(isLikelyUsSymbol("0700.HK")).toBe(false);
  });

  it("parses Nasdaq institutional holdings and short interest payloads", () => {
    const holders = parseInstitutionalHoldings(
      {
        data: {
          holdingsTransactions: {
            table: {
              rows: [
                {
                  ownerName: "Vanguard Group Inc",
                  date: "09/30/2026",
                  sharesHeld: "2,000,000",
                  sharesChange: "50,000",
                  sharesChangePCT: "2.56%",
                  marketValue: "$250,000",
                  url: "/market-activity/institutional-portfolio/vanguard-1",
                },
              ],
            },
          },
        },
      },
      20_000_000,
    );
    expect(holders).toHaveLength(1);
    expect(holders[0]?.marketValue).toBe(250_000_000);
    expect(holders[0]?.pctOfShares).toBeCloseTo(10);

    const si = parseShortInterest({
      data: {
        shortInterestTable: {
          rows: [
            {
              settlementDate: "11/29/2026",
              interest: "1,500,000",
              avgDailyShareVolume: "300,000",
              daysToCover: "5.00",
            },
          ],
        },
      },
    });
    expect(si).toHaveLength(1);
    expect(si[0]?.daysToCover).toBe(5);
  });

  it("parses live Nasdaq ShareoutstandingTotal (millions) and numeric daysToCover", () => {
    const holders = parseInstitutionalHoldings({
      data: {
        ownershipSummary: {
          SharesOutstandingPCT: { value: "80.16%" },
          ShareoutstandingTotal: { value: "24,000" },
        },
        holdingsTransactions: {
          table: {
            rows: [
              {
                ownerName: "Vanguard Group Inc",
                date: "12/31/2025",
                sharesHeld: "2,266,683,275",
                sharesChange: "43,149,475",
                sharesChangePCT: "1.941%",
                marketValue: "$320,101,012",
                url: "/market-activity/institutional-portfolio/vanguard-group-inc-61322",
              },
            ],
          },
        },
      },
    });
    expect(holders[0]?.pctOfShares).toBeCloseTo(9.4445, 3);

    const si = parseShortInterest({
      data: {
        shortInterestTable: {
          rows: [
            {
              settlementDate: "11/30/2026",
              interest: "333,748,482",
              avgDailyShareVolume: "397,322,858",
              daysToCover: 1,
            },
          ],
        },
      },
    });
    expect(si[0]?.daysToCover).toBe(1);
  });

  it("filters 13D and 13G activist filings", () => {
    const tags = parseActivistFilings([
      { form: "10-K", filed: "2026-02-01", reportDate: "2025-12-31", accession: "1", description: "", url: "https://www.sec.gov/1" },
      { form: "SC 13D/A", filed: "2026-03-01", reportDate: null, accession: "2", description: "Activist stake", url: "https://www.sec.gov/2" },
      { form: "SC 13G", filed: "2026-02-15", reportDate: null, accession: "3", description: "Passive stake", url: "https://www.sec.gov/3" },
    ]);
    expect(tags.map((t) => t.form)).toEqual(["SC 13D/A", "SC 13G"]);
  });

  it("parses Yahoo quoteSummary institutional ownership and short interest", () => {
    const holders = parseYahooInstitutionalHoldings({
      defaultKeyStatistics: { sharesOutstanding: { raw: 24_000_000_000 } },
      institutionOwnership: {
        ownershipList: [
          {
            organization: "Blackrock Inc.",
            reportDate: { fmt: "2026-09-30" },
            position: { raw: 1_940_885_915 },
            value: { raw: 274_091_911_285 },
            pctHeld: { raw: 0.0809 },
            pctChange: { raw: -0.0005 },
          },
        ],
      },
    });
    expect(holders).toHaveLength(1);
    expect(holders[0]?.marketValue).toBe(274_091_911_285);
    expect(holders[0]?.pctOfShares).toBeCloseTo(8.09, 2);
    expect(holders[0]?.sharesChangePct).toBeCloseTo(-0.05, 3);

    const si = parseYahooShortInterest({
      defaultKeyStatistics: {
        dateShortInterest: { fmt: "2026-11-30" },
        sharesShort: { raw: 333_748_482 },
        sharesShortPriorMonth: { raw: 279_579_505 },
        sharesShortPreviousMonthDate: { fmt: "2026-10-30" },
        shortRatio: { raw: 0.95 },
      },
    });
    expect(si).toHaveLength(2);
    expect(si[0]).toMatchObject({ settlementDate: "2026-11-30", interest: 333_748_482, daysToCover: 0.95 });
    expect(si[1]).toMatchObject({ settlementDate: "2026-10-30", interest: 279_579_505 });
  });
});
