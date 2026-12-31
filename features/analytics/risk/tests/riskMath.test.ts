import { describe, expect, it } from "vitest";
import {
  alignReturns,
  cholesky,
  computeActualPerformanceRisk,
  computeLiquidity,
  computePortfolioRisk,
  computeWindowedPerformanceMetrics,
  covarianceMatrix,
  evaluateLimits,
  evaluateStress,
  herfindahlIndex,
  historicalVarCvar,
  monteCarloVarCvar,
  normInv,
  parametricVarCvar,
  STRESS_SCENARIOS,
} from "../riskMath";
import { partitionRiskLimits, RISK_LIMIT_METRICS, RISK_LIMIT_METRIC_ORDER, type DailyClosePoint, type RiskLimit, type RiskPositionInput } from "../types";

function makeSeries(closes: number[], dates?: string[]): DailyClosePoint[] {
  return closes.map((close, i) => {
    const day = String(i + 1).padStart(2, "0");
    return { date: dates?.[i] ?? `2025-01-${day}`, close };
  });
}

describe("riskMath", () => {
  describe("alignReturns", () => {
    it("aligns common return dates and orders symbols alphabetically", () => {
      const series = {
        MSFT: [
          { date: "2025-01-01", close: 100 },
          { date: "2025-01-02", close: 110 },
          { date: "2025-01-03", close: 99 },
          { date: "2025-01-06", close: 108.9 },
        ],
        AAPL: [
          { date: "2025-01-02", close: 200 },
          { date: "2025-01-03", close: 204 },
          { date: "2025-01-06", close: 201.96 },
          { date: "2025-01-07", close: 205 },
        ],
      };
      const out = alignReturns(series);
      expect(out.symbols).toEqual(["AAPL", "MSFT"]);
      expect(out.dates).toEqual(["2025-01-03", "2025-01-06"]);
      expect(out.matrix).toHaveLength(2);
      expect(out.matrix[0]![0]).toBeCloseTo(0.02, 6);
      expect(out.matrix[0]![1]).toBeCloseTo(-0.01, 6);
      expect(out.matrix[1]![0]).toBeCloseTo(-0.1, 6);
      expect(out.matrix[1]![1]).toBeCloseTo(0.1, 6);
    });

    it("returns empty structures when no dates overlap", () => {
      const out = alignReturns({
        AAA: makeSeries([100, 101], ["2025-01-01", "2025-01-02"]),
        BBB: makeSeries([100, 101], ["2025-02-01", "2025-02-02"]),
      });
      expect(out).toEqual({ dates: [], symbols: [], matrix: [] });
    });
  });

  describe("covarianceMatrix & cholesky", () => {
    it("computes symmetric sample covariance", () => {
      const cov = covarianceMatrix([
        [0.01, -0.02, 0.03, -0.01],
        [0.02, -0.01, 0.04, -0.02],
      ]);
      expect(cov).toHaveLength(2);
      expect(cov[0]![1]).toBeCloseTo(cov[1]![0]!, 12);
      expect(cov[0]![0]).toBeGreaterThan(0);
      expect(cov[1]![1]).toBeGreaterThan(0);
    });

    it("reconstructs a positive-definite matrix via L * L^T", () => {
      const mat = [
        [0.0004, 0.00018],
        [0.00018, 0.0009],
      ];
      const l = cholesky(mat);
      for (let i = 0; i < 2; i++) {
        for (let j = 0; j < 2; j++) {
          let sum = 0;
          for (let k = 0; k < 2; k++) sum += l[i]![k]! * l[j]![k]!;
          expect(sum).toBeCloseTo(mat[i]![j]!, 10);
        }
      }
      expect(l[0]![1]).toBe(0);
    });

    it("regularizes a singular/rank-deficient matrix without NaNs", () => {
      const singular = [
        [0.0004, 0.0004],
        [0.0004, 0.0004],
      ];
      const l = cholesky(singular);
      expect(l).toHaveLength(2);
      for (const row of l) {
        for (const v of row) expect(Number.isFinite(v)).toBe(true);
      }
    });
  });

  describe("VaR & CVaR", () => {
    it("matches standard normal quantiles for normInv", () => {
      expect(normInv(0.5)).toBeCloseTo(0, 6);
      expect(normInv(0.95)).toBeCloseTo(1.6448536, 5);
      expect(normInv(0.99)).toBeCloseTo(2.3263479, 5);
    });

    it("computes historical VaR and CVaR with sqrt(horizon) scaling", () => {
      const returns = Array.from({ length: 100 }, (_, i) => -0.05 + i * 0.001);
      const d1 = historicalVarCvar(returns, 95, 1);
      const d10 = historicalVarCvar(returns, 95, 10);
      expect(d1.varPct).toBeCloseTo(4.5, 4);
      expect(d1.cvarPct).toBeGreaterThanOrEqual(d1.varPct);
      expect(d10.varPct).toBeCloseTo(d1.varPct * Math.sqrt(10), 4);
      expect(d10.cvarPct).toBeCloseTo(d1.cvarPct * Math.sqrt(10), 4);
    });

    it("computes parametric VaR and CVaR with CVaR > VaR", () => {
      const res95 = parametricVarCvar(20, 95, 1);
      const res99 = parametricVarCvar(20, 99, 1);
      expect(res95.varPct).toBeCloseTo((20 / Math.sqrt(252)) * normInv(0.95), 4);
      expect(res95.cvarPct).toBeGreaterThan(res95.varPct);
      expect(res99.varPct).toBeGreaterThan(res95.varPct);
    });

    it("runs deterministic seeded Monte Carlo converging near parametric VaR", () => {
      const cov = [
        [0.0002, 0.00005],
        [0.00005, 0.0003],
      ];
      const weights = [0.6, 0.4];
      const a = monteCarloVarCvar(weights, cov, 95, 10000, 123);
      const b = monteCarloVarCvar(weights, cov, 95, 10000, 123);
      expect(a).toEqual(b);

      const portDailyVar =
        weights[0]! ** 2 * cov[0]![0]! +
        2 * weights[0]! * weights[1]! * cov[0]![1]! +
        weights[1]! ** 2 * cov[1]![1]!;
      const annVolPct = Math.sqrt(portDailyVar * 252) * 100;
      const param = parametricVarCvar(annVolPct, 95, 1);
      expect(Math.abs(a.varPct - param.varPct)).toBeLessThan(0.2);
      expect(a.cvarPct).toBeGreaterThanOrEqual(a.varPct);
    });
  });

  describe("computePortfolioRisk", () => {
    it("computes metrics and Component VaR summing to 1D parametric VaR", () => {
      const n = 30;
      const dates = Array.from({ length: n }, (_, i) => `2025-01-${String(i + 1).padStart(2, "0")}`);
      const aaplCloses: number[] = [100];
      const barcCloses: number[] = [200];
      for (let i = 1; i < n; i++) {
        const waveA = Math.sin(i * 0.7) * 0.02 + 0.001;
        const waveB = Math.cos(i * 0.5) * 0.015 + 0.0005;
        aaplCloses.push(aaplCloses[i - 1]! * (1 + waveA));
        barcCloses.push(barcCloses[i - 1]! * (1 + waveB));
      }

      const positions: RiskPositionInput[] = [
        { symbol: "AAPL", name: "Apple Inc.", currency: "USD", quantity: 100, marketValueGbp: 60000 },
        { symbol: "BARC", name: "Barclays plc", currency: "GBX", quantity: 20000, marketValueGbp: 40000 },
      ];
      const summary = computePortfolioRisk(
        positions,
        { AAPL: makeSeries(aaplCloses, dates), BARC: makeSeries(barcCloses, dates) },
        95,
        100000,
      );

      expect(summary.observations).toBe(n - 1);
      expect(summary.grossExposureGbp).toBe(100000);
      expect(summary.netExposureGbp).toBe(100000);
      expect(summary.maxWeightPct).toBeCloseTo(60, 4);
      expect(summary.annualVolPct).toBeGreaterThan(0);
      expect(summary.sharpe).not.toBeNull();
      expect(summary.sortino).not.toBeNull();
      expect(summary.maxDrawdownPct).toBeGreaterThanOrEqual(0);
      expect(summary.historical10d.varPct).toBeCloseTo(summary.historical1d.varPct * Math.sqrt(10), 4);
      expect(summary.parametric10d.varPct).toBeCloseTo(summary.parametric1d.varPct * Math.sqrt(10), 4);

      const paramVarGbp = (summary.parametric1d.varPct / 100) * summary.navGbp;
      const sumCompVar = summary.positions.reduce((s, p) => s + (p.componentVarGbp ?? 0), 0);
      expect(sumCompVar).toBeCloseTo(paramVarGbp, 4);
    });
  });

  describe("stress testing", () => {
    it("includes all required preset scenarios", () => {
      const names = STRESS_SCENARIOS.map((s) => s.name);
      expect(names).toEqual([
        "2008 GFC",
        "2020 COVID Shock",
        "2022 Rate Shock",
        "Tech -25%",
        "USD/GBP +10%",
        "USD/GBP -10%",
        "Rates +200bps",
      ]);
    });

    it("applies tech override, FX only to USD, and duration to bonds", () => {
      const positions: RiskPositionInput[] = [
        { symbol: "NVDA", name: "NVIDIA", currency: "USD", quantity: 100, marketValueGbp: 50000 },
        { symbol: "ULVR", name: "Unilever", currency: "GBX", quantity: 1000, marketValueGbp: 30000 },
        { symbol: "GILT", name: "UK Gilt", assetClass: "bond", currency: "GBP", quantity: 200, marketValueGbp: 20000, durationYears: 5 },
      ];
      const tech = STRESS_SCENARIOS.find((s) => s.id === "tech_m25")!;
      const techRes = evaluateStress(positions, tech);
      expect(techRes.positions.find((p) => p.symbol === "NVDA")!.equityImpactGbp).toBeCloseTo(-12500, 4);
      expect(techRes.positions.find((p) => p.symbol === "ULVR")!.equityImpactGbp).toBeCloseTo(-2400, 4);
      expect(techRes.positions.find((p) => p.symbol === "GILT")!.totalImpactGbp).toBeCloseTo(0, 4);

      const usdDown = STRESS_SCENARIOS.find((s) => s.id === "usdgbp_m10")!;
      const fxRes = evaluateStress(positions, usdDown);
      expect(fxRes.totalImpactGbp).toBeCloseTo(-5000, 4);
      expect(fxRes.totalImpactPct).toBeCloseTo(-5, 4);

      const rates = STRESS_SCENARIOS.find((s) => s.id === "rates_p200")!;
      const ratesRes = evaluateStress(positions, rates);
      expect(ratesRes.positions.find((p) => p.symbol === "GILT")!.ratesImpactGbp).toBeCloseTo(-2000, 4);
    });
  });

  describe("liquidity & limits", () => {
    it("computes days to liquidate at 10% and 20% ADV and HHI", () => {
      const positions: RiskPositionInput[] = [
        { symbol: "AAPL", exchange: "XNAS", currency: "USD", quantity: 1000, marketValueGbp: 50000 },
        { symbol: "THIN", exchange: "XLON", currency: "GBX", quantity: 20000, marketValueGbp: 50000 },
      ];
      const liq = computeLiquidity(positions, { AAPL: 1000000, THIN: 50000 }, 100000);
      const thin = liq.find((r) => r.symbol === "THIN")!;
      const aapl = liq.find((r) => r.symbol === "AAPL")!;
      expect(thin.daysAt10PctAdv).toBeCloseTo(4, 4);
      expect(thin.daysAt20PctAdv).toBeCloseTo(2, 4);
      expect(thin.tier).toBe("Watch");
      expect(aapl.daysAt10PctAdv).toBeCloseTo(0.01, 4);
      expect(aapl.tier).toBe("Liquid");
      expect(herfindahlIndex([0.5, 0.5])).toBeCloseTo(5000, 4);
      expect(herfindahlIndex([1])).toBeCloseTo(10000, 4);
    });

    it("evaluates active limits and ignores paused or passing limits", () => {
      const limits: RiskLimit[] = [
        {
          limitId: "l1",
          name: "Weight cap",
          metric: "max_weight_pct",
          threshold: 25,
          severity: "breach",
          active: true,
          note: null,
          createdBy: "JF",
          createdAt: "2025-01-01T00:00:00.000Z",
          version: 1,
        },
        {
          limitId: "l2",
          name: "VaR warn",
          metric: "var_95_pct",
          threshold: 2,
          severity: "warn",
          active: true,
          note: null,
          createdBy: "JF",
          createdAt: "2025-01-01T00:00:00.000Z",
          version: 1,
        },
        {
          limitId: "l3",
          name: "Paused DD",
          metric: "max_drawdown_pct",
          threshold: 5,
          severity: "breach",
          active: false,
          note: null,
          createdBy: "JF",
          createdAt: "2025-01-01T00:00:00.000Z",
          version: 1,
        },
        {
          limitId: "l4",
          name: "Gross ok",
          metric: "gross_exposure_pct",
          threshold: 150,
          severity: "breach",
          active: true,
          note: null,
          createdBy: "JF",
          createdAt: "2025-01-01T00:00:00.000Z",
          version: 1,
        },
      ];
      const breaches = evaluateLimits(limits, {
        max_weight_pct: 32,
        var_95_pct: 2.5,
        max_drawdown_pct: 12,
        gross_exposure_pct: 100,
        days_to_liquidate: 1,
      });
      expect(breaches.map((b) => b.limitId)).toEqual(["l1", "l2"]);
      expect(breaches[0]!.excess).toBeCloseTo(7, 4);
    });

    it("evaluates floor (min) and actual-performance cap limits accurately", () => {
      const limits: RiskLimit[] = [
        {
          limitId: "dd",
          name: "Actual DD <= 10%",
          metric: "actual_drawdown_pct",
          threshold: 10,
          severity: "breach",
          active: true,
          note: null,
          createdBy: "PM",
          createdAt: "2025-01-01T00:00:00.000Z",
          version: 1,
        },
        {
          limitId: "sh",
          name: "Min Sharpe >= 0.5",
          metric: "min_sharpe",
          threshold: 0.5,
          severity: "warn",
          active: true,
          note: null,
          createdBy: "PM",
          createdAt: "2025-01-01T00:00:00.000Z",
          version: 1,
        },
        {
          limitId: "cash",
          name: "Min Cash >= 5%",
          metric: "min_cash_pct",
          threshold: 5,
          severity: "warn",
          active: true,
          note: null,
          createdBy: "PM",
          createdAt: "2025-01-01T00:00:00.000Z",
          version: 1,
        },
      ];
      const breaches = evaluateLimits(limits, {
        max_weight_pct: null,
        var_95_pct: null,
        max_drawdown_pct: null,
        gross_exposure_pct: null,
        days_to_liquidate: null,
        actual_drawdown_pct: 12.5,
        min_sharpe: 0.2,
        min_cash_pct: 8,
      });
      expect(breaches.map((b) => [b.limitId, b.direction, Number(b.excess.toFixed(2))])).toEqual([
        ["dd", "max", 2.5],
        ["sh", "min", 0.3],
      ]);
      expect(breaches[1]!.message).toContain("min 0.50");
    });

    it("computes actual realised Sharpe, drawdown, beta, and Jensen alpha from NAV curve", () => {
      const curve = [
        { date: "2026-01-02", navGbp: 100 },
        { date: "2026-01-03", navGbp: 102 },
        { date: "2026-01-04", navGbp: 101 },
        { date: "2026-01-05", navGbp: 105 },
        { date: "2026-01-06", navGbp: 103 },
        { date: "2026-01-07", navGbp: 106 },
        { date: "2026-01-08", navGbp: 104 },
      ];
      const bench = [
        { date: "2026-01-02", close: 100 },
        { date: "2026-01-03", close: 101 },
        { date: "2026-01-04", close: 100.5 },
        { date: "2026-01-05", close: 102 },
        { date: "2026-01-06", close: 101.5 },
        { date: "2026-01-07", close: 102.5 },
        { date: "2026-01-08", close: 102 },
      ];
      const actual = computeActualPerformanceRisk(curve, bench, "SPY", 0);
      expect(actual.observations).toBe(6);
      expect(actual.totalReturnPct).toBeCloseTo(4, 4);
      expect(actual.currentDrawdownPct).toBeCloseTo(((106 - 104) / 106) * 100, 3);
      expect(actual.maxDrawdownPct).toBeCloseTo(((105 - 103) / 105) * 100, 3);
      expect(actual.sharpe).not.toBeNull();
      expect(actual.beta).not.toBeNull();
      expect(actual.beta!).toBeGreaterThan(1);
      expect(actual.alphaAnnPct).not.toBeNull();
      expect(actual.benchmarkReturnPct).toBeCloseTo(2, 4);
    });

    it("computes windowed Sharpe and alpha across 1W, 1M, 3M, YTD, 1Y, and Overall", () => {
      const curve: { date: string; navGbp: number }[] = [];
      const bench: DailyClosePoint[] = [];
      let nav = 100;
      let bpx = 100;
      for (let i = 0; i < 400; i++) {
        const d = new Date(Date.UTC(2025, 10, 1 + i)).toISOString().slice(0, 10);
        const r = i < 380 ? 0.0005 + Math.sin(i * 0.2) * 0.006 : -0.005 + Math.sin(i * 0.7) * 0.003;
        const br = 0.0004 + Math.sin(i * 0.2) * 0.005;
        nav *= 1 + r;
        bpx *= 1 + br;
        curve.push({ date: d, navGbp: nav });
        bench.push({ date: d, close: bpx });
      }

      const rows = computeWindowedPerformanceMetrics(curve, bench, "SPY", 0.04);
      expect(rows.map((r) => r.window)).toEqual(["1W", "1M", "3M", "YTD", "1Y", "ALL"]);
      const overall = rows.find((r) => r.window === "ALL")!;
      const w1w = rows.find((r) => r.window === "1W")!;
      expect(overall.label).toBe("Overall");
      expect(overall.sharpe).not.toBeNull();
      expect(w1w.sharpe).not.toBeNull();
      // Last 1W was strictly negative while Overall is positive -> distinct Sharpe values
      expect(w1w.returnPct!).toBeLessThan(0);
      expect(overall.returnPct!).toBeGreaterThan(0);
      expect(w1w.sharpe!).not.toBeCloseTo(overall.sharpe!, 2);

      // Short curve returns nulls gracefully instead of fake numbers
      const shortRows = computeWindowedPerformanceMetrics(
        [{ date: "2026-12-30", navGbp: 100 }],
        bench,
        "SPY",
        0.04,
      );
      expect(shortRows.every((r) => r.sharpe === null && r.alphaAnnPct === null)).toBe(true);
    });

    it("classifies Actual vs Historical/Model Testing limits and partitions cleanly", () => {
      for (const m of RISK_LIMIT_METRIC_ORDER) {
        const meta = RISK_LIMIT_METRICS[m] as { category: string; scope?: string };
        if (meta.category === "Historical / Liquidity") {
          expect(meta.scope).toBe("testing");
        } else {
          expect(meta.scope).toBe("actual");
        }
      }

      const mixed: RiskLimit[] = [
        { limitId: "a1", name: "DD", metric: "actual_drawdown_pct", threshold: 10, severity: "breach", active: true, note: null, createdBy: "PM", createdAt: "", version: 1 },
        { limitId: "a2", name: "Wt", metric: "max_weight_pct", threshold: 20, severity: "warn", active: true, note: null, createdBy: "PM", createdAt: "", version: 1 },
        { limitId: "t1", name: "VaR", metric: "var_95_pct", threshold: 3, severity: "warn", active: true, note: null, createdBy: "PM", createdAt: "", version: 1 },
        { limitId: "t2", name: "Hist DD", metric: "max_drawdown_pct", threshold: 25, severity: "warn", active: true, note: null, createdBy: "PM", createdAt: "", version: 1 },
        { limitId: "t3", name: "Liq", metric: "days_to_liquidate", threshold: 5, severity: "warn", active: true, note: null, createdBy: "PM", createdAt: "", version: 1 },
      ];
      const { actual, testing } = partitionRiskLimits(mixed);
      expect(actual.map((l) => l.limitId)).toEqual(["a1", "a2"]);
      expect(testing.map((l) => l.limitId)).toEqual(["t1", "t2", "t3"]);
    });
  });
});
