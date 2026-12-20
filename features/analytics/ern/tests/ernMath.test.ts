// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { FundamentalsResponse } from "@shared/api";
import {
  computeAltmanZ,
  computeBeatStreak,
  computeBeneishM,
  computePiotroski,
  computePostEarningsDrift,
  computeQualityScorecard,
  surprisePct,
} from "../ernMath";
import {
  parseEarningsCalendar,
  parseEarningsForecast,
  parseEarningsSurprise,
  parseYahooEarningsCalendar,
  parseYahooEarningsForecast,
  parseYahooEarningsSurprise,
} from "../ernData";

describe("ernMath", () => {
  it("computes earnings surprise percentages and guards zero/null estimates", () => {
    expect(surprisePct(1.2, 1.0)).toBeCloseTo(20, 6);
    expect(surprisePct(0.8, 1.0)).toBeCloseTo(-20, 6);
    expect(surprisePct(-0.5, -1.0)).toBeCloseTo(50, 6);
    expect(surprisePct(1.0, 0)).toBeNull();
    expect(surprisePct(null, 1.0)).toBeNull();
  });

  it("computes consecutive beat/miss/inline streaks skipping leading unreported rows", () => {
    expect(
      computeBeatStreak([
        { actual: null, estimate: 1.5 },
        { actual: 1.6, estimate: 1.4 },
        { actual: 1.3, estimate: 1.2 },
        { actual: 1.1, estimate: 1.15 },
      ]),
    ).toEqual({ kind: "beat", count: 2 });

    expect(
      computeBeatStreak([
        { actual: 0.9, estimate: 1.0 },
        { actual: 0.8, estimate: 0.95 },
        { actual: 1.1, estimate: 1.0 },
      ]),
    ).toEqual({ kind: "miss", count: 2 });

    expect(computeBeatStreak([{ actual: 1.0, estimate: 1.0 }])).toEqual({ kind: "inline", count: 1 });
    expect(computeBeatStreak([{ actual: null, estimate: 1.0 }])).toEqual({ kind: "none", count: 0 });
  });

  it("computes T+1, T+5, and T+20 post-earnings drift from daily bars", () => {
    const bars = Array.from({ length: 25 }, (_, i) => ({
      date: `2026-01-${String(i + 1).padStart(2, "0")}`,
      close: 100 + i * 2,
    }));
    const drift = computePostEarningsDrift("2026-01-03", bars);
    // anchor close at 2026-01-03 is 104
    expect(drift.t1).toBeCloseTo(((106 - 104) / 104) * 100, 6);
    expect(drift.t5).toBeCloseTo(((114 - 104) / 104) * 100, 6);
    expect(drift.t20).toBeCloseTo(((144 - 104) / 104) * 100, 6);

    expect(computePostEarningsDrift("2025-12-01", bars)).toEqual({ t1: null, t5: null, t20: null });
  });

  it("scores all 9 Piotroski signals accurately", () => {
    const prev = {
      netIncome: 100,
      totalAssets: 1000,
      operatingCashFlow: 110,
      longTermDebt: 300,
      currentAssets: 400,
      currentLiabilities: 200,
      dilutedShares: 100,
      revenue: 800,
      grossProfit: 400,
    };
    const curr = {
      netIncome: 150,
      totalAssets: 1000,
      operatingCashFlow: 200,
      longTermDebt: 200,
      currentAssets: 500,
      currentLiabilities: 200,
      dilutedShares: 98,
      revenue: 900,
      grossProfit: 500,
    };
    const score = computePiotroski(curr, prev);
    expect(score.maxAvailable).toBe(9);
    expect(score.total).toBe(9);
    expect(score.signals).toHaveLength(9);
    expect(score.signals.every((s) => s.passed === true)).toBe(true);
  });

  it("computes Altman Z-score with exact manufacturing coefficients", () => {
    const z = computeAltmanZ({
      workingCapital: 200,
      retainedEarnings: 300,
      ebit: 150,
      marketCap: 1200,
      totalLiabilities: 400,
      revenue: 900,
      totalAssets: 1000,
    });
    // 1.2*(0.2) + 1.4*(0.3) + 3.3*(0.15) + 0.6*(3.0) + 1.0*(0.9) = 3.855
    expect(z).toBeCloseTo(3.855, 6);
    expect(
      computeAltmanZ({
        workingCapital: 200,
        retainedEarnings: 300,
        ebit: 150,
        marketCap: 1200,
        totalLiabilities: 0,
        revenue: 900,
        totalAssets: 1000,
      }),
    ).toBeNull();
  });

  it("computes Beneish M-score with neutral fallbacks and flags elevated risk", () => {
    const lowRisk = computeBeneishM(
      { revenue: 1050, grossProfit: 525, totalAssets: 1000, netIncome: 100, operatingCashFlow: 140, totalLiabilities: 400 },
      { revenue: 1000, grossProfit: 500, totalAssets: 1000, netIncome: 90, operatingCashFlow: 110, totalLiabilities: 420 },
    );
    expect(lowRisk).not.toBeNull();
    expect(lowRisk!.flag).toBe("low_risk");

    const elevated = computeBeneishM(
      {
        revenue: 2000,
        receivables: 800,
        grossProfit: 600,
        totalAssets: 1000,
        netIncome: 400,
        operatingCashFlow: -50,
        totalLiabilities: 500,
      },
      {
        revenue: 1000,
        receivables: 100,
        grossProfit: 500,
        totalAssets: 1000,
        netIncome: 100,
        operatingCashFlow: 100,
        totalLiabilities: 400,
      },
    );
    expect(elevated).not.toBeNull();
    expect(elevated!.flag).toBe("elevated");
  });

  it("builds a complete QualityScorecard from FundamentalsResponse", () => {
    const fa: FundamentalsResponse = {
      listingId: "XNAS:NVDA",
      cik: "0001045810",
      entityName: "NVIDIA CORP",
      currency: "USD",
      taxonomy: "us-gaap",
      tags: {},
      annual: [
        {
          label: "FY2024",
          fiscalYear: 2024,
          fiscalQuarter: null,
          start: "2023-01-30",
          end: "2024-01-28",
          form: "10-K",
          filed: "2024-02-21",
          values: {
            revenue: 600,
            grossProfit: 440,
            operatingIncome: 330,
            netIncome: 300,
            operatingCashFlow: 280,
            capex: 20,
            cash: 250,
            totalAssets: 650,
            totalLiabilities: 220,
            equity: 430,
            longTermDebt: 85,
            dilutedShares: 25,
          },
        },
        {
          label: "FY2025",
          fiscalYear: 2025,
          fiscalQuarter: null,
          start: "2024-01-29",
          end: "2025-01-26",
          form: "10-K",
          filed: "2025-02-26",
          values: {
            revenue: 1300,
            grossProfit: 975,
            operatingIncome: 810,
            netIncome: 720,
            operatingCashFlow: 640,
            capex: 30,
            cash: 430,
            totalAssets: 1100,
            totalLiabilities: 320,
            equity: 780,
            longTermDebt: 80,
            dilutedShares: 24.5,
          },
        },
      ],
      quarterly: [],
      sharesOutstanding: { value: 24.5, asOf: "2025-01-26" },
      latestFiling: null,
      builtAt: "2025-03-01T00:00:00Z",
      stale: false,
      reason: null,
    };

    const card = computeQualityScorecard(fa, 3000);
    expect(card.periodLabel).toBe("FY2025");
    expect(card.prevPeriodLabel).toBe("FY2024");
    expect(card.piotroski.maxAvailable).toBe(8);
    expect(card.piotroski.total).toBeGreaterThanOrEqual(6);
    expect(card.altmanZ).not.toBeNull();
    expect(card.altmanZone).toBe("safe");
    expect(card.beneish).not.toBeNull();
    expect(card.fcfToNetIncome).toBeCloseTo(610 / 720, 6);
    expect(card.netShareDilutionPct).toBeCloseTo(-2, 6);
    expect(card.sloanAccrual).toBeCloseTo((720 - 640) / 875, 6);
  });
});

describe("ernData parsers", () => {
  it("parses Nasdaq surprise, forecast, and calendar JSON payloads", () => {
    const surprise = parseEarningsSurprise({
      data: {
        earningsSurpriseTable: {
          rows: [{ fiscalQtrEnd: "Jan 2026", dateReported: "02/25/2026", eps: "0.89", consensusForecast: "$0.84", percentageSurprise: "5.95", noOfEsts: "15" }],
        },
      },
    });
    expect(surprise).toEqual([
      {
        fiscalQuarter: "Jan 2026",
        dateReported: "2026-02-25",
        epsActual: 0.89,
        epsForecast: 0.84,
        surprisePct: 5.95,
        numEstimates: 15,
      },
    ]);

    const forecast = parseEarningsForecast({
      data: {
        quarterlyForecast: {
          rows: [{ fiscalEnd: "Apr 2026", consensusEPSForecast: "0.93", highEPSForecast: "1.05", lowEPSForecast: "0.85", noOfEstimates: "12", up: "8", down: "1" }],
        },
      },
    });
    expect(forecast).toHaveLength(1);
    expect(forecast[0]!.cadence).toBe("quarterly");

    const cal = parseEarningsCalendar({
      data: {
        rows: [{ symbol: "nvda", name: "NVIDIA Corp", time: "time-after-hours", marketCap: "$3.0T", fiscalQuarterEnding: "Jan/2026", epsForecast: "$0.84", noOfEsts: "15", lastYearEPS: "$0.52", lastYearRptDt: "02/21/2025" }],
      },
    });
    expect(cal[0]).toMatchObject({ symbol: "NVDA", time: "AMC", epsForecast: 0.84, lastYearRptDt: "2025-02-21" });
  });

  it("parses Yahoo quoteSummary earningsHistory, earningsTrend, and visualization calendar", () => {
    const surprise = parseYahooEarningsSurprise({
      earningsHistory: {
        history: [
          { quarter: { fmt: "2026-01-31" }, epsActual: { raw: 1.62 }, epsEstimate: { raw: 1.54 }, surprisePercent: { raw: 0.0532 } },
          { quarter: { fmt: "2026-04-30" }, epsActual: { raw: 1.85 }, epsEstimate: { raw: 1.75 }, surprisePercent: { raw: 0.0571 } },
        ],
      },
    });
    expect(surprise).toHaveLength(2);
    expect(surprise[0]).toMatchObject({ fiscalQuarter: "2026-04-30", dateReported: "2026-04-30", epsActual: 1.85 });
    expect(surprise[0]?.surprisePct).toBeCloseTo(5.71, 2);

    const forecast = parseYahooEarningsForecast({
      earningsTrend: {
        trend: [
          {
            period: "0q",
            endDate: "2027-01-31",
            earningsEstimate: { avg: { raw: 2.87 }, high: { raw: 3.11 }, low: { raw: 2.54 }, numberOfAnalysts: { raw: 43 } },
            epsRevisions: { upLast30days: { raw: 12 }, downLast30days: { raw: 2 } },
          },
          {
            period: "+1y",
            endDate: "2028-01-31",
            earningsEstimate: { avg: { raw: 12.1 } },
          },
        ],
      },
    });
    expect(forecast[0]).toMatchObject({ fiscalEnd: "2027-01-31", cadence: "quarterly", consensusEps: 2.87, numEstimates: 43, numUp: 12, numDown: 2 });
    expect(forecast[1]).toMatchObject({ fiscalEnd: "2028-01-31", cadence: "yearly", consensusEps: 12.1 });

    const cal = parseYahooEarningsCalendar({
      finance: {
        result: [
          {
            documents: [
              {
                columns: [
                  { id: "ticker" },
                  { id: "companyshortname" },
                  { id: "startdatetime" },
                  { id: "startdatetimetype" },
                  { id: "epsestimate" },
                ],
                rows: [["jpm", "JPMorgan Chase", "2027-01-14T13:30:00.000Z", "BMO", 4.15]],
              },
            ],
          },
        ],
      },
    });
    expect(cal[0]).toMatchObject({ symbol: "JPM", name: "JPMorgan Chase", time: "BMO", epsForecast: 4.15 });
  });
});
