import { describe, expect, it } from "vitest";
import type { Bar } from "@shared/api";
import {
  parseBocPolicyJson,
  parseBocYieldsJson,
  parseBoeCsv,
  parseEcbCsv,
  parseMofJpCsv,
  parseUsdTreasuryCsv,
} from "../cbRates";
import {
  alignedReturnCorrelations,
  buildCrossMatrix,
  computeCipForward,
  computeCurrencyExposure,
  computeRsi,
  computeZScore,
  interpolateCurveRate,
  latestSma,
  realisedVolPct,
  resolvePairSpot,
  trailingReturnPct,
  ytdReturnPct,
} from "../fxMath";

function makeBars(closes: number[], startDate = "2026-01-01"): Bar[] {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  return closes.map((close, i) => ({
    date: new Date(startMs + i * 86_400_000).toISOString().slice(0, 10),
    open: close,
    high: close * 1.005,
    low: close * 0.995,
    close,
    volume: null,
  }));
}

describe("fxMath", () => {
  it("triangulates cross-rate matrix accurately from USD spot legs", () => {
    const spots = {
      GBPUSD: 1.25,
      EURUSD: 1.10,
      USDJPY: 150.0,
      USDCAD: 1.40,
    };
    const m = buildCrossMatrix(["GBP", "EUR", "USD", "JPY", "CAD"], spots);
    expect(m["GBP"]?.["GBP"]).toBe(1);
    expect(m["GBP"]?.["USD"]).toBeCloseTo(1.25, 8);
    expect(m["USD"]?.["GBP"]).toBeCloseTo(0.8, 8);
    expect(m["EUR"]?.["GBP"]).toBeCloseTo(1.10 / 1.25, 8);
    expect(m["GBP"]?.["JPY"]).toBeCloseTo(1.25 * 150.0, 6);
    expect(m["JPY"]?.["EUR"]).toBeCloseTo((1 / 150.0) / 1.10, 8);
    expect(resolvePairSpot("EUR", "CAD", spots)).toBeCloseTo(1.10 * 1.40, 8);
  });

  it("computes annualised realised volatility, returns, SMA, RSI(14), and z-score", () => {
    // Alternating +1% / -1% daily log returns -> known volatility.
    const closes: number[] = [100];
    for (let i = 1; i <= 65; i++) {
      const r = i % 2 === 1 ? 0.01 : -0.01;
      closes.push(closes[i - 1]! * Math.exp(r));
    }
    const vol20 = realisedVolPct(closes, 20);
    expect(vol20).not.toBeNull();
    // Sample std of 10 (+0.01) and 10 (-0.01) is sqrt(20/19) * 0.01
    const expected = Math.sqrt(20 / 19) * 0.01 * Math.sqrt(252) * 100;
    expect(vol20!).toBeCloseTo(expected, 6);

    // Strictly rising series -> RSI = 100.
    const up = Array.from({ length: 20 }, (_, i) => 100 + i);
    expect(computeRsi(up, 14)).toBe(100);
    // Strictly falling series -> RSI = 0.
    const down = Array.from({ length: 20 }, (_, i) => 120 - i);
    expect(computeRsi(down, 14)).toBe(0);
    // Flat series -> RSI = 50, z-score = 0.
    const flat = Array.from({ length: 65 }, () => 1.25);
    expect(computeRsi(flat, 14)).toBe(50);
    expect(computeZScore(flat, 60)).toBe(0);
    expect(latestSma(up, 5)).toBeCloseTo(117, 6);

    const bars = makeBars([100, 102, 105, 110], "2025-12-30");
    expect(trailingReturnPct(bars, 1)).toBeCloseTo(((110 - 105) / 105) * 100, 6);
    // Prior year last bar is 2025-12-31 = 102.
    expect(ytdReturnPct(bars)).toBeCloseTo(((110 - 102) / 102) * 100, 6);
  });

  it("computes aligned Pearson correlations", () => {
    const a = makeBars([100, 102, 101, 104, 106, 105, 108]);
    const b = makeBars([50, 51, 50.5, 52, 53, 52.5, 54]); // perfectly positively correlated
    const c = makeBars([100, 98, 99, 96, 94, 95, 92]); // inversely moved
    const { matrix, sampleCount } = alignedReturnCorrelations({ A: a, B: b, C: c }, ["A", "B", "C"], 10);
    expect(sampleCount).toBe(6);
    expect(matrix[0]?.[1]).toBeCloseTo(1, 6);
    expect(matrix[0]?.[2]).toBeLessThan(-0.99);
  });

  it("computes CIP-implied forwards and pip scaling for standard and JPY pairs", () => {
    const gbpUsd = computeCipForward({
      pair: "GBPUSD",
      spot: 1.25,
      rateBasePct: 4.5,
      rateQuotePct: 4.0,
      tenorYears: 0.25,
      tenorLabel: "3M",
      realisedVolPct: 8.0,
    });
    const expectedGbpFwd = 1.25 * ((1 + 0.04 * 0.25) / (1 + 0.045 * 0.25));
    expect(gbpUsd.forward).toBeCloseTo(expectedGbpFwd, 8);
    expect(gbpUsd.forwardPointsPips).toBeCloseTo((expectedGbpFwd - 1.25) * 10_000, 6);
    expect(gbpUsd.carryAnnPct).toBeCloseTo(0.5, 8);
    expect(gbpUsd.carryToVol).toBeCloseTo(0.5 / 8.0, 8);

    const usdJpy = computeCipForward({
      pair: "USDJPY",
      spot: 150.0,
      rateBasePct: 4.25,
      rateQuotePct: 0.5,
      tenorYears: 1,
      tenorLabel: "1Y",
    });
    const expectedJpyFwd = 150.0 * ((1 + 0.005) / (1 + 0.0425));
    expect(usdJpy.forward).toBeCloseTo(expectedJpyFwd, 8);
    expect(usdJpy.forwardPointsPips).toBeCloseTo((expectedJpyFwd - 150.0) * 100, 6);
    expect(usdJpy.carryToVol).toBeNull();
  });

  it("computes portfolio currency exposure and GBP P&L sensitivity normalising GBX to GBP", () => {
    const summary = computeCurrencyExposure(
      [
        { currency: "GBX", kind: "equity", marketValueGbp: 20_000 },
        { currency: "USD", kind: "equity", marketValueGbp: 50_000 },
        { currency: "USD", kind: "cash", marketValueGbp: 10_000 },
        { currency: "EUR", kind: "equity", marketValueGbp: -10_000 },
        { currency: "GBP", kind: "cash", marketValueGbp: 30_000 },
      ],
      100_000,
      { USD: 0.8, EUR: 0.85 },
      { USD: 10, EUR: 6 },
    );

    const usd = summary.rows.find((r) => r.currency === "USD")!;
    expect(usd.netGbp).toBe(60_000);
    expect(usd.grossGbp).toBe(60_000);
    expect(usd.pnlPlus1PctGbp).toBeCloseTo(600, 6);
    expect(usd.pnlMinus1PctGbp).toBeCloseTo(-600, 6);
    expect(usd.pnlPlus1SigmaGbp).toBeCloseTo(60_000 * (10 / Math.sqrt(252) / 100), 6);

    const gbp = summary.rows.find((r) => r.currency === "GBP")!;
    expect(gbp.equityGbp).toBe(20_000);
    expect(gbp.cashGbp).toBe(30_000);
    expect(gbp.pnlPlus1PctGbp).toBe(0);

    expect(summary.foreignNetGbp).toBe(50_000);
    expect(summary.foreignGrossGbp).toBe(70_000);
    expect(summary.allForeignPlus1PctGbp).toBeCloseTo(500, 6);
    expect(summary.allForeignMinus1PctGbp).toBeCloseTo(-500, 6);
  });
});

describe("Central bank yield curve parsers", () => {
  it("parses US Treasury CSV newest-first", () => {
    const csv = `Date,"1 Mo","3 Mo","2 Yr","10 Yr","30 Yr"\n12/14/2026,4.35,4.30,4.15,4.40,4.62\n12/15/2026,4.34,4.28,4.12,4.45,4.68\n`;
    const rows = parseUsdTreasuryCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.date).toBe("2026-12-15");
    expect(rows[0]?.rates["1M"]).toBeCloseTo(4.34);
    expect(rows[0]?.rates["10Y"]).toBeCloseTo(4.45);
  });

  it("parses ECB SDMX CSV format=csvdata", () => {
    const csv = [
      "KEY,FREQ,REF_AREA,CURRENCY,TIME_PERIOD,OBS_VALUE",
      "YC.B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y,B,U2,EUR,2026-12-12,2.41",
      "YC.B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y,B,U2,EUR,2026-12-15,2.45",
      "YC.B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y,B,U2,EUR,2026-12-14,",
    ].join("\n");
    const obs = parseEcbCsv(csv);
    expect(obs).toHaveLength(2);
    expect(obs[0]).toEqual({ date: "2026-12-15", value: 2.45 });
    expect(obs[1]).toEqual({ date: "2026-12-12", value: 2.41 });
  });

  it("parses Bank of England IADB CSV dynamically and handles absent/empty series", () => {
    const csvFull = [
      "DATE,IUDBEDR,IUDMNZC,IUDMNPY,IUDMNLG",
      "12 Dec 26,4.75,4.32,4.35,4.85",
      "15 Dec 26,4.50,4.41,4.44,",
    ].join("\n");
    const full = parseBoeCsv(csvFull);
    expect(full.policyRate).toBeCloseTo(4.50);
    expect(full.policyDate).toBe("2026-12-15");
    expect(full.history[0]?.rates["10Y"]).toBeCloseTo(4.41);
    expect(full.history[0]?.rates["20Y"]).toBeUndefined();
    expect(full.history[1]?.rates["20Y"]).toBeCloseTo(4.85);

    // Absent IUDMNZC -> gracefully falls back to IUDMNPY for 10Y.
    const csvPartial = [
      "DATE,IUDBEDR,IUDMNPY",
      "15 Dec 26,4.50,4.44",
    ].join("\n");
    const partial = parseBoeCsv(csvPartial);
    expect(partial.policyRate).toBeCloseTo(4.50);
    expect(partial.history[0]?.rates["10Y"]).toBeCloseTo(4.44);
  });

  it("parses Japan MOF jgbcme.csv with title preamble and '-' gaps", () => {
    const csv = [
      "Interest Rate",
      "Date,1Y,2Y,5Y,10Y,20Y,30Y,40Y",
      "2026/12/12,0.45,0.61,0.75,1.08,1.88,2.27,-",
      "2026/12/15,0.48,0.63,0.78,1.12,1.91,2.30,2.65",
    ].join("\n");
    const rows = parseMofJpCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.date).toBe("2026-12-15");
    expect(rows[0]?.rates["1Y"]).toBeCloseTo(0.48);
    expect(rows[0]?.rates["40Y"]).toBeCloseTo(2.65);
    expect(rows[1]?.rates["40Y"]).toBeUndefined();
  });

  it("parses Bank of Canada Valet benchmark yields and V39079 policy rate JSON", () => {
    const yieldsJson = {
      observations: [
        {
          d: "2026-12-12",
          "BD.CDN.2YR.DQ.YLD": { v: "2.95" },
          "BD.CDN.5YR.DQ.YLD": { v: "2.89" },
          "BD.CDN.10YR.DQ.YLD": { v: "3.14" },
          "BD.CDN.LONG.DQ.YLD": { v: "3.28" },
        },
        {
          d: "2026-12-15",
          "BD.CDN.2YR.DQ.YLD": { v: "3.01" },
          "BD.CDN.5YR.DQ.YLD": { v: "2.96" },
          "BD.CDN.10YR.DQ.YLD": { v: "3.22" },
          "BD.CDN.LONG.DQ.YLD": { v: "" },
        },
      ],
    };
    const rows = parseBocYieldsJson(yieldsJson);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.date).toBe("2026-12-15");
    expect(rows[0]?.rates["2Y"]).toBeCloseTo(3.01);
    expect(rows[0]?.rates["10Y"]).toBeCloseTo(3.22);
    expect(rows[0]?.rates["30Y"]).toBeUndefined();
    expect(rows[1]?.rates["30Y"]).toBeCloseTo(3.28);

    const policyJson = {
      observations: [
        { d: "2026-12-12", V39079: { v: "3.25" } },
        { d: "2026-12-15", V39079: { v: "3.00" } },
      ],
    };
    expect(parseBocPolicyJson(policyJson)).toEqual({ rate: 3.0, date: "2026-12-15" });
  });

  it("interpolates yield curve rate between tenors and policy rate", () => {
    const snap = {
      currency: "USD" as const,
      source: "test",
      policyLabel: "proxy",
      policyRate: 4.0,
      policyDate: "2026-12-15",
      asOf: "2026-12-15",
      rates: { "1Y": 4.4, "3Y": 4.0 },
      history: [],
      fetchedAt: "2026-12-15T00:00:00Z",
      partial: false,
      error: null,
    };
    expect(interpolateCurveRate(snap, 2)).toBeCloseTo(4.2, 6);
    expect(interpolateCurveRate(snap, 0.5)).toBeCloseTo(4.2, 6);
    expect(interpolateCurveRate(snap, 1)).toBeCloseTo(4.4, 6);
  });
});
