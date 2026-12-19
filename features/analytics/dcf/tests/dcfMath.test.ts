import { describe, expect, it } from "vitest";
import type { FundamentalsResponse } from "@shared/api";
import {
  buildFootballField,
  computeBeta,
  computeWacc,
  defaultAssumptionsFromFundamentals,
  projectDcf,
  scenarioSummary,
  sensitivityMatrix,
  solveReverseDcf,
} from "../dcfMath";
import type { DcfAssumptions } from "../types";

const BASE: DcfAssumptions = {
  years: 5,
  revenueGrowthPct: 12,
  ebitMarginPct: 25,
  taxRatePct: 21,
  daPctOfRev: 4,
  capexPctOfRev: 5,
  nwcPctOfRevDelta: 2,
  waccPct: 10,
  terminalGrowthPct: 2.5,
  exitEvEbitdaMultiple: 14,
  cash: 10_000_000_000,
  totalDebt: 5_000_000_000,
  dilutedShares: 1_000_000_000,
  baseRevenue: 20_000_000_000,
  baseEbitda: 5_800_000_000,
  currentPrice: 120,
};

describe("dcfMath", () => {
  it("projects 5-year and 10-year DCF cash flows and terminal values accurately", () => {
    const r5 = projectDcf(BASE);
    expect(r5.projections).toHaveLength(5);
    const y1 = r5.projections[0]!;
    expect(y1.revenue).toBeCloseTo(22_400_000_000, 0);
    expect(y1.ebit).toBeCloseTo(5_600_000_000, 0);
    expect(y1.nopat).toBeCloseTo(4_424_000_000, 0);
    expect(y1.da).toBeCloseTo(896_000_000, 0);
    expect(y1.capex).toBeCloseTo(1_120_000_000, 0);
    expect(y1.deltaNwc).toBeCloseTo(48_000_000, 0);
    expect(y1.ufcf).toBeCloseTo(y1.nopat + y1.da - y1.capex - y1.deltaNwc, 2);
    expect(y1.pvUfcf).toBeCloseTo(y1.ufcf / 1.1, 2);

    expect(r5.terminalValueGordon).not.toBeNull();
    expect(r5.evGordon).toBeCloseTo(r5.pvUfcfSum + r5.pvTerminalGordon!, 2);
    expect(r5.equityValueGordon).toBeCloseTo(r5.evGordon! + BASE.cash - BASE.totalDebt, 2);
    expect(r5.pricePerShareGordon).toBeCloseTo(r5.equityValueGordon! / BASE.dilutedShares, 6);
    expect(r5.evExit).toBeCloseTo(r5.pvUfcfSum + r5.pvTerminalExit, 2);
    expect(r5.impliedPrice).toBeCloseTo((r5.pricePerShareGordon! + r5.pricePerShareExit!) / 2, 6);
    expect(r5.upsidePct).toBeCloseTo(((r5.impliedPrice! - 120) / 120) * 100, 6);

    const r10 = projectDcf({ ...BASE, years: 10 });
    expect(r10.projections).toHaveLength(10);
    expect(r10.projections[9]!.revenue).toBeCloseTo(BASE.baseRevenue * Math.pow(1.12, 10), 0);
  });

  it("returns null Gordon terminal value when WACC <= terminal growth", () => {
    const res = projectDcf({ ...BASE, waccPct: 2.5, terminalGrowthPct: 2.5 });
    expect(res.terminalValueGordon).toBeNull();
    expect(res.pricePerShareGordon).toBeNull();
    expect(res.pricePerShareExit).not.toBeNull();
    expect(res.impliedPrice).toBeCloseTo(res.pricePerShareExit!, 6);
  });

  it("computes WACC and historical beta", () => {
    const wacc = computeWacc({
      riskFreePct: 4.0,
      beta: 1.2,
      erpPct: 5.0,
      preTaxCostOfDebtPct: 6.0,
      taxRatePct: 20,
      marketCap: 800,
      totalDebt: 200,
    });
    // Ke = 10%, Kd after tax = 4.8%, WACC = 0.8*10 + 0.2*4.8 = 8.96%
    expect(wacc).toBeCloseTo(8.96, 6);

    const waccNoCap = computeWacc({
      riskFreePct: 4.0,
      beta: 1.0,
      erpPct: 5.0,
      preTaxCostOfDebtPct: 6.0,
      taxRatePct: 20,
      marketCap: 0,
      totalDebt: 0,
    });
    expect(waccNoCap).toBeCloseTo(9.0, 6);

    const bench = [-0.02, -0.01, 0, 0.01, 0.02];
    const asset = bench.map((r) => r * 1.5 + 0.001);
    expect(computeBeta(asset, bench)).toBeCloseTo(1.5, 6);
    expect(computeBeta([0.01], [0.01])).toBeNull();
    expect(computeBeta([0.01, 0.02, 0.03], [0.01, 0.01, 0.01])).toBeNull();
  });

  it("builds sensitivity matrices with expected dimensions and monotonicity", () => {
    const grid = sensitivityMatrix(BASE, "wacc", [8, 10, 12], "tg", [2, 2.5, 3]);
    expect(grid.cells).toHaveLength(3);
    expect(grid.cells[0]).toHaveLength(3);
    // Higher WACC lowers value; higher TG raises value.
    expect(grid.cells[0]![1]!).toBeGreaterThan(grid.cells[2]![1]!);
    expect(grid.cells[1]![2]!).toBeGreaterThan(grid.cells[1]![0]!);

    const altGrid = sensitivityMatrix(BASE, "revGrowth", [5, 10, 15], "exitMultiple", [10, 14, 18]);
    expect(altGrid.cells[2]![2]!).toBeGreaterThan(altGrid.cells[0]![0]!);
  });

  it("solves reverse DCF CAGR and returns null when out of bounds", () => {
    const targetRes = projectDcf({ ...BASE, revenueGrowthPct: 18.5 });
    const solved = solveReverseDcf(BASE, targetRes.pricePerShareGordon!);
    expect(solved).not.toBeNull();
    expect(solved!).toBeCloseTo(18.5, 2);

    expect(solveReverseDcf(BASE, -10)).toBeNull();
    expect(solveReverseDcf(BASE, 1_000_000)).toBeNull();
  });

  it("computes scenario summaries and football field bars", () => {
    const s = scenarioSummary(BASE);
    expect(s.bear.impliedPrice!).toBeLessThan(s.base.impliedPrice!);
    expect(s.bull.impliedPrice!).toBeGreaterThan(s.base.impliedPrice!);
    expect(s.weightedPrice).toBeCloseTo(
      0.25 * s.bear.impliedPrice! + 0.5 * s.base.impliedPrice! + 0.25 * s.bull.impliedPrice!,
      6,
    );

    const bars = buildFootballField({
      currentPrice: 120,
      week52Low: 80,
      week52High: 150,
      bear: s.bear,
      base: s.base,
      bull: s.bull,
      peerImpliedLow: 95,
      peerImpliedHigh: 145,
    });
    expect(bars.map((b) => b.id)).toEqual(["w52", "dcf-gordon", "dcf-exit", "dcf-blend", "peers"]);
    for (const bar of bars) {
      expect(bar.high).toBeGreaterThanOrEqual(bar.mid);
      expect(bar.mid).toBeGreaterThanOrEqual(bar.low);
    }
  });

  it("seeds default assumptions from SEC EDGAR FundamentalsResponse and handles null", () => {
    const fallback = defaultAssumptionsFromFundamentals(null, 100, 4.5, 1.2);
    expect(fallback.years).toBe(5);
    expect(fallback.baseRevenue).toBeGreaterThan(0);
    expect(fallback.riskFreePct).toBeCloseTo(4.5, 2);

    const fa: FundamentalsResponse = {
      listingId: "XNAS:ACME",
      cik: "0000000001",
      entityName: "Acme Corp",
      currency: "USD",
      taxonomy: "us-gaap",
      tags: {},
      annual: [
        {
          label: "FY2024",
          fiscalYear: 2024,
          fiscalQuarter: null,
          start: "2024-01-01",
          end: "2024-12-31",
          form: "10-K",
          filed: "2025-02-01",
          values: { revenue: 100e9 },
        },
        {
          label: "FY2025",
          fiscalYear: 2025,
          fiscalQuarter: null,
          start: "2025-01-01",
          end: "2025-12-31",
          form: "10-K",
          filed: "2026-02-01",
          values: {
            revenue: 120e9,
            operatingIncome: 36e9,
            netIncome: 28e9,
            operatingCashFlow: 34e9,
            capex: -6e9,
            cash: 25e9,
            longTermDebt: 10e9,
            dilutedShares: 2e9,
          },
        },
      ],
      quarterly: [],
      sharesOutstanding: { value: 2e9, asOf: "2026-02-01" },
      latestFiling: null,
      builtAt: "2026-02-02T00:00:00Z",
      stale: false,
      reason: null,
    };

    const seeded = defaultAssumptionsFromFundamentals(fa, 150, 4.25, 1.3);
    expect(seeded.baseRevenue).toBeCloseTo(120e9, 0);
    expect(seeded.revenueGrowthPct).toBeCloseTo(20, 1);
    expect(seeded.ebitMarginPct).toBeCloseTo(30, 1);
    expect(seeded.capexPctOfRev).toBeCloseTo(5, 1);
    expect(seeded.cash).toBeCloseTo(25e9, 0);
    expect(seeded.totalDebt).toBeCloseTo(10e9, 0);
    expect(seeded.dilutedShares).toBeCloseTo(2e9, 0);
  });
});
