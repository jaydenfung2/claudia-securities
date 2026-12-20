import { describe, expect, it } from "vitest";
import { gramSchmidtOrthogonalise } from "@shared/math/linalg";
import {
  buildOrthogonalFactorReturns,
  computeFactorModel,
  parseYahooChartSeries,
  resolveSectorEtf,
  runOrthogonalFactorRegression,
  SECTOR_ETF_MAP,
  toInvertedYieldChangeMap,
} from "../factorMath";
import { evaluateStress, STRESS_SCENARIOS } from "../riskMath";
import type { DailyClosePoint, RiskPositionInput } from "../types";

/** Deterministic Mulberry32 PRNG for reproducible synthetic return series. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNormal(rand: () => number): () => number {
  return () => {
    const u1 = Math.max(1e-12, rand());
    const u2 = rand();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
}

function makeDates(count: number): string[] {
  const out: string[] = [];
  const start = Date.UTC(2024, 0, 2);
  let cur = start;
  while (out.length < count) {
    const d = new Date(cur);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      out.push(d.toISOString().slice(0, 10));
    }
    cur += 86_400_000;
  }
  return out;
}

function returnsToCloses(dates: string[], returns: number[], start = 100): DailyClosePoint[] {
  const pts: DailyClosePoint[] = [{ date: dates[0]!, close: start }];
  let px = start;
  for (let i = 0; i < returns.length; i++) {
    px *= 1 + returns[i]!;
    pts.push({ date: dates[i + 1]!, close: px });
  }
  return pts;
}

describe("factorMath", () => {
  describe("SECTOR_ETF_MAP & resolveSectorEtf", () => {
    it("maps canonical sectors, semiconductor industry, and Yahoo aliases", () => {
      expect(SECTOR_ETF_MAP["Technology"]).toBe("XLK");
      expect(SECTOR_ETF_MAP["Semiconductors"]).toBe("SMH");
      expect(SECTOR_ETF_MAP["Financials"]).toBe("XLF");
      expect(SECTOR_ETF_MAP["Healthcare"]).toBe("XLV");
      expect(SECTOR_ETF_MAP["Energy"]).toBe("XLE");
      expect(SECTOR_ETF_MAP["Industrials"]).toBe("XLI");
      expect(SECTOR_ETF_MAP["Consumer Cyclical"]).toBe("XLY");
      expect(SECTOR_ETF_MAP["Consumer Defensive"]).toBe("XLP");
      expect(SECTOR_ETF_MAP["Utilities"]).toBe("XLU");
      expect(SECTOR_ETF_MAP["Real Estate"]).toBe("XLRE");
      expect(SECTOR_ETF_MAP["Basic Materials"]).toBe("XLB");
      expect(SECTOR_ETF_MAP["Communication Services"]).toBe("XLC");

      expect(resolveSectorEtf("Technology", "Semiconductors")).toBe("SMH");
      expect(resolveSectorEtf("Technology", "Software—Infrastructure")).toBe("XLK");
      expect(resolveSectorEtf("Financial Services", "Banks—Diversified")).toBe("XLF");
      expect(resolveSectorEtf("Health Care", "Drug Manufacturers")).toBe("XLV");
      expect(resolveSectorEtf("Unknown Sector", null)).toBe("IWM");
      expect(resolveSectorEtf(null, null)).toBe("IWM");
    });
  });

  describe("orthogonality & exact variance decomposition", () => {
    it("drives all off-diagonal factor correlations below 1e-10", () => {
      const n = 252;
      const randN = makeNormal(makeRng(7));
      const mkt = Array.from({ length: n }, () => randN() * 0.01);
      // Strongly correlated industry, rates, usd, and credit series
      const ind = mkt.map((m) => 1.15 * m + randN() * 0.008);
      const rates = mkt.map((m, i) => -0.35 * m + 0.2 * ind[i]! + randN() * 0.007);
      const usd = mkt.map((m, i) => -0.25 * m - 0.3 * rates[i]! + randN() * 0.005);
      const credit = mkt.map((m, i) => 0.4 * m + 0.15 * ind[i]! + 0.1 * usd[i]! + randN() * 0.004);

      const y = mkt.map((m, i) => 0.0005 + 1.1 * m + 0.6 * ind[i]! + 0.3 * rates[i]! + randN() * 0.005);
      const res = runOrthogonalFactorRegression(y, [mkt, ind, rates, usd, credit]);
      expect(res).not.toBeNull();
      const { correlations, maxOffDiagCorr, summary } = res!;

      expect(maxOffDiagCorr).toBeLessThan(1e-10);
      for (let i = 0; i < correlations.length; i++) {
        expect(correlations[i]![i]).toBeCloseTo(1, 12);
        for (let j = 0; j < correlations.length; j++) {
          if (i !== j) expect(Math.abs(correlations[i]![j]!)).toBeLessThan(1e-10);
        }
      }

      // Exact Euler variance decomposition additivity < 1e-8
      const pctSum =
        summary.decomp.marketVarPct +
        summary.decomp.industryVarPct +
        summary.decomp.macroVarPct +
        summary.decomp.idioVarPct;
      expect(Math.abs(pctSum - 100)).toBeLessThan(1e-8);

      const varSum =
        summary.decomp.factorVarsDaily.reduce((s, v) => s + v, 0) + summary.decomp.idioVarDaily;
      expect(Math.abs(varSum - summary.decomp.totalVarDaily)).toBeLessThan(1e-12);
    });
  });

  describe("synthetic known-beta recovery", () => {
    it("recovers exact alpha, orthogonal betas, R2=1, and additive variance shares without noise", () => {
      const n = 252;
      const randN = makeNormal(makeRng(42));
      const rawMarket = Array.from({ length: n }, () => randN() * 0.011);
      const rawIndustry = rawMarket.map((m) => 0.9 * m + randN() * 0.009);
      const rawRates = rawMarket.map((m, i) => -0.3 * m + 0.25 * rawIndustry[i]! + randN() * 0.008);
      const rawUsd = rawMarket.map((m, i) => -0.2 * m + 0.15 * rawRates[i]! + randN() * 0.006);

      // Construct orthogonal basis matching Gram-Schmidt output
      const ortho = gramSchmidtOrthogonalise([rawMarket, rawIndustry, rawRates, rawUsd]).orthogonal;
      const trueAlpha = 0.0004;
      const trueBetas = [1.25, 0.75, -0.4, 0.3];

      const y = Array.from({ length: n }, (_, t) => {
        let val = trueAlpha;
        for (let k = 0; k < trueBetas.length; k++) {
          val += trueBetas[k]! * ortho[k]![t]!;
        }
        return val;
      });

      const res = runOrthogonalFactorRegression(y, [rawMarket, rawIndustry, rawRates, rawUsd]);
      expect(res).not.toBeNull();
      const { summary, maxOffDiagCorr } = res!;

      expect(maxOffDiagCorr).toBeLessThan(1e-10);
      expect(summary.alphaDaily).toBeCloseTo(trueAlpha, 10);
      for (let k = 0; k < trueBetas.length; k++) {
        expect(summary.betas[k]).toBeCloseTo(trueBetas[k]!, 10);
      }
      expect(summary.r2).toBeCloseTo(1, 10);
      expect(summary.decomp.idioVarPct).toBeCloseTo(0, 8);

      const sumPct =
        summary.decomp.marketVarPct +
        summary.decomp.industryVarPct +
        summary.decomp.macroVarPct +
        summary.decomp.idioVarPct;
      expect(Math.abs(sumPct - 100)).toBeLessThan(1e-8);
    });

    it("recovers approximate known betas on noisy synthetic returns", () => {
      const n = 504;
      const randN = makeNormal(makeRng(99));
      const rawMarket = Array.from({ length: n }, () => randN() * 0.01);
      const rawIndustry = rawMarket.map((m) => 0.8 * m + randN() * 0.01);
      const rawRates = rawMarket.map((m) => -0.2 * m + randN() * 0.01);

      const ortho = gramSchmidtOrthogonalise([rawMarket, rawIndustry, rawRates]).orthogonal;
      const trueBetas = [1.1, -0.5, 0.35];
      const y = Array.from({ length: n }, (_, t) => {
        return (
          0.0002 +
          trueBetas[0]! * ortho[0]![t]! +
          trueBetas[1]! * ortho[1]![t]! +
          trueBetas[2]! * ortho[2]![t]! +
          randN() * 0.002
        );
      });

      const res = runOrthogonalFactorRegression(y, [rawMarket, rawIndustry, rawRates]);
      expect(res).not.toBeNull();
      expect(res!.summary.betas[0]).toBeCloseTo(1.1, 1);
      expect(res!.summary.betas[1]).toBeCloseTo(-0.5, 1);
      expect(res!.summary.betas[2]).toBeCloseTo(0.35, 1);
      expect(res!.summary.r2).toBeGreaterThan(0.95);
    });
  });

  describe("computeFactorModel end-to-end", () => {
    it("computes portfolio, holdings, rolling 60D betas, and additive variance shares", () => {
      const nReturns = 140;
      const dates = makeDates(nReturns + 1);
      const randN = makeNormal(makeRng(1234));

      const spyR = Array.from({ length: nReturns }, () => randN() * 0.01);
      const smhR = spyR.map((r) => 1.3 * r + randN() * 0.009);
      const xlfR = spyR.map((r) => 0.9 * r + randN() * 0.007);
      const tltR = spyR.map((r) => -0.3 * r + randN() * 0.008);
      const dxyR = spyR.map((r) => -0.2 * r + randN() * 0.005);
      const hygR = spyR.map((r) => 0.55 * r + randN() * 0.004);
      const lqdR = spyR.map((r) => 0.25 * r + randN() * 0.004);

      const nvdaR = spyR.map((r, i) => 1.2 * r + 0.65 * smhR[i]! + randN() * 0.01);
      const jpmR = spyR.map((r, i) => 0.95 * r + 0.7 * xlfR[i]! - 0.3 * tltR[i]! + randN() * 0.006);

      const positions: RiskPositionInput[] = [
        {
          symbol: "NVDA",
          name: "NVIDIA",
          sector: "Technology",
          industry: "Semiconductors",
          currency: "USD",
          quantity: 100,
          marketValueGbp: 60000,
        },
        {
          symbol: "JPM",
          name: "JPMorgan Chase",
          sector: "Financial Services",
          industry: "Banks—Diversified",
          currency: "USD",
          quantity: 200,
          marketValueGbp: 40000,
        },
      ];

      const result = computeFactorModel({
        positions,
        positionSeries: {
          NVDA: returnsToCloses(dates, nvdaR),
          JPM: returnsToCloses(dates, jpmR),
        },
        factorSeries: {
          SPY: returnsToCloses(dates, spyR),
          SMH: returnsToCloses(dates, smhR),
          XLF: returnsToCloses(dates, xlfR),
          TLT: returnsToCloses(dates, tltR),
          "DX-Y.NYB": returnsToCloses(dates, dxyR),
          HYG: returnsToCloses(dates, hygR),
          LQD: returnsToCloses(dates, lqdR),
        },
        navGbp: 100000,
        marketProxy: "SPY",
        enabledMacros: ["rates", "usd", "credit"],
        lookbackDays: 252,
      });

      expect(result.observations).toBe(nReturns);
      expect(result.ratesSource).toBe("TLT");
      expect(result.unavailableMacros).toEqual([]);
      expect(result.factors).toHaveLength(5);
      expect(result.maxOffDiagCorr).toBeLessThan(1e-10);
      expect(result.portfolio).not.toBeNull();

      const pd = result.portfolio!.decomp;
      expect(Math.abs(pd.marketVarPct + pd.industryVarPct + pd.macroVarPct + pd.idioVarPct - 100)).toBeLessThan(1e-8);

      expect(result.rolling).toHaveLength(nReturns - 60 + 1);
      for (const pt of result.rolling) {
        expect(pt.betas).toHaveLength(5);
        for (const b of pt.betas) expect(Number.isFinite(b)).toBe(true);
      }

      const nvdaRow = result.holdings.find((h) => h.symbol === "NVDA")!;
      const jpmRow = result.holdings.find((h) => h.symbol === "JPM")!;
      expect(nvdaRow.sectorEtf).toBe("SMH");
      expect(jpmRow.sectorEtf).toBe("XLF");
      for (const row of result.holdings) {
        expect(row.regression).not.toBeNull();
        const d = row.regression!.decomp;
        expect(Math.abs(d.marketVarPct + d.industryVarPct + d.macroVarPct + d.idioVarPct - 100)).toBeLessThan(1e-8);
      }
    });

    it("falls back to inverted ^TNX yield changes when TLT is unavailable", () => {
      const nReturns = 40;
      const dates = makeDates(nReturns + 1);
      const randN = makeNormal(makeRng(2025));
      const spyR = Array.from({ length: nReturns }, () => randN() * 0.01);
      const xlkR = spyR.map((r) => 1.1 * r + randN() * 0.008);
      const tnxLevels: DailyClosePoint[] = dates.map((date, i) => ({
        date,
        close: 4.2 + Math.sin(i * 0.3) * 0.15,
      }));
      const invMap = toInvertedYieldChangeMap(tnxLevels);
      expect(invMap.size).toBe(nReturns);

      const res = computeFactorModel({
        positions: [
          {
            symbol: "MSFT",
            sector: "Technology",
            industry: "Software—Infrastructure",
            currency: "USD",
            quantity: 50,
            marketValueGbp: 50000,
          },
        ],
        positionSeries: { MSFT: returnsToCloses(dates, xlkR) },
        factorSeries: {
          SPY: returnsToCloses(dates, spyR),
          XLK: returnsToCloses(dates, xlkR),
          "^TNX": tnxLevels,
        },
        navGbp: 50000,
        marketProxy: "SPY",
        enabledMacros: ["rates"],
        lookbackDays: 126,
      });

      expect(res.ratesSource).toBe("^TNX");
      expect(res.unavailableMacros).toEqual([]);
      expect(res.portfolio).not.toBeNull();
      expect(res.maxOffDiagCorr).toBeLessThan(1e-10);
    });

    it("computes detailed per-industry & multi-tenor rates orthogonality, additivity, and breakdowns", () => {
      const nReturns = 160;
      const dates = makeDates(nReturns + 1);
      const randN = makeNormal(makeRng(777));

      const spyR = Array.from({ length: nReturns }, () => randN() * 0.01 + 0.0004);
      const smhR = spyR.map((r) => 1.35 * r + randN() * 0.009);
      const xlfR = spyR.map((r) => 0.9 * r + randN() * 0.007);
      const xleR = spyR.map((r) => 0.7 * r + randN() * 0.011);
      const shyR = spyR.map((r) => -0.05 * r + randN() * 0.0015);
      const iefR = spyR.map((r) => -0.18 * r + 0.8 * shyR[0]! + randN() * 0.004);
      const tltR = spyR.map((r, i) => -0.32 * r + 0.7 * iefR[i]! + randN() * 0.007);
      const dxyR = spyR.map((r) => -0.2 * r + randN() * 0.005);
      const hygR = spyR.map((r) => 0.55 * r + randN() * 0.004);
      const lqdR = spyR.map((r) => 0.25 * r + randN() * 0.004);

      const nvdaR = spyR.map((r, i) => 1.1 * r + 0.7 * smhR[i]! + randN() * 0.008);
      const jpmR = spyR.map((r, i) => 0.9 * r + 0.75 * xlfR[i]! - 0.25 * tltR[i]! + randN() * 0.006);
      const xomR = spyR.map((r, i) => 0.7 * r + 0.8 * xleR[i]! + randN() * 0.007);

      const positions: RiskPositionInput[] = [
        { symbol: "JPM", name: "JPMorgan", sector: "Financials", currency: "USD", quantity: 100, marketValueGbp: 30000 },
        { symbol: "NVDA", name: "NVIDIA", sector: "Technology", industry: "Semiconductors", currency: "USD", quantity: 100, marketValueGbp: 50000 },
        { symbol: "XOM", name: "Exxon", sector: "Energy", currency: "USD", quantity: 100, marketValueGbp: 20000 },
      ];

      const result = computeFactorModel({
        positions,
        positionSeries: {
          NVDA: returnsToCloses(dates, nvdaR),
          JPM: returnsToCloses(dates, jpmR),
          XOM: returnsToCloses(dates, xomR),
        },
        factorSeries: {
          SPY: returnsToCloses(dates, spyR),
          SMH: returnsToCloses(dates, smhR),
          XLF: returnsToCloses(dates, xlfR),
          XLE: returnsToCloses(dates, xleR),
          SHY: returnsToCloses(dates, shyR),
          IEF: returnsToCloses(dates, iefR),
          TLT: returnsToCloses(dates, tltR),
          "DX-Y.NYB": returnsToCloses(dates, dxyR),
          HYG: returnsToCloses(dates, hygR),
          LQD: returnsToCloses(dates, lqdR),
        },
        navGbp: 100000,
        marketProxy: "SPY",
        enabledMacros: ["rates", "usd", "credit"],
        lookbackDays: 252,
        granularity: "detailed",
      });

      expect(result.granularity).toBe("detailed");
      expect(result.ratesSource).toBe("TLT");
      expect(result.unavailableMacros).toEqual([]);
      // 1 Market + 3 Sector ETFs (SMH, XLF, XLE) + 3 Rate Tenors (SHY, IEF, TLT) + USD + Credit = 9
      expect(result.factors).toHaveLength(9);
      expect(result.factors.slice(1, 4).map((f) => f.shortLabel)).toEqual(["SMH", "XLF", "XLE"]);
      expect(result.factors.slice(4, 7).map((f) => f.shortLabel)).toEqual(["SHY 1-3Y", "IEF 7-10Y", "TLT 20Y+"]);
      expect(result.maxOffDiagCorr).toBeLessThan(1e-10);
      expect(result.portfolio).not.toBeNull();

      // Exact Euler variance additivity < 1e-8
      const pd = result.portfolio!.decomp;
      const factorSum = pd.factorVarPcts.reduce((s, v) => s + v, 0);
      expect(Math.abs(factorSum + pd.idioVarPct - 100)).toBeLessThan(1e-8);
      expect(Math.abs(pd.marketVarPct + pd.industryVarPct + pd.macroVarPct + pd.idioVarPct - 100)).toBeLessThan(1e-8);

      // Industry breakdown ordered by |weightPct| descending with populated stats
      expect(result.industryBreakdown).toHaveLength(3);
      expect(result.industryBreakdown.map((r) => r.etf)).toEqual(["SMH", "XLF", "XLE"]);
      for (const row of result.industryBreakdown) {
        expect(row.beta).not.toBeNull();
        expect(row.tStat).not.toBeNull();
        expect(row.varSharePct).not.toBeNull();
        expect(row.volContribPct).not.toBeNull();
      }
      const indVarSum = result.industryBreakdown.reduce((s, r) => s + (r.varSharePct ?? 0), 0);
      expect(Math.abs(indVarSum - pd.industryVarPct)).toBeLessThan(1e-8);

      // Rates breakdown contains SHY, IEF, TLT
      expect(result.ratesBreakdown.map((r) => r.etf)).toEqual(["SHY", "IEF", "TLT"]);
      for (const row of result.ratesBreakdown) {
        expect(row.beta).not.toBeNull();
        expect(row.tStat).not.toBeNull();
        expect(row.varSharePct).not.toBeNull();
      }

      // Un-demeaned factor-mimicking returns match input length and remain orthogonal
      expect(result.factorPortfolioReturns).toHaveLength(9);
      const fPerpCheck = buildOrthogonalFactorReturns(
        [spyR, smhR, xlfR],
        result.projectionLoadings.slice(0, 3).map((r) => r.slice(0, 3)),
      );
      expect(fPerpCheck[0]).toEqual(spyR);
      expect(fPerpCheck[1]).toHaveLength(nReturns);
    });

    it("populates industryBreakdown and ratesBreakdown even in summary mode", () => {
      const nReturns = 60;
      const dates = makeDates(nReturns + 1);
      const randN = makeNormal(makeRng(321));
      const spyR = Array.from({ length: nReturns }, () => randN() * 0.01);
      const xlkR = spyR.map((r) => 1.1 * r + randN() * 0.008);
      const shyR = spyR.map((r) => -0.05 * r + randN() * 0.002);
      const iefR = spyR.map((r) => -0.15 * r + randN() * 0.004);
      const tltR = spyR.map((r) => -0.3 * r + randN() * 0.007);

      const res = computeFactorModel({
        positions: [
          { symbol: "AAPL", sector: "Technology", currency: "USD", quantity: 100, marketValueGbp: 100000 },
        ],
        positionSeries: { AAPL: returnsToCloses(dates, xlkR) },
        factorSeries: {
          SPY: returnsToCloses(dates, spyR),
          XLK: returnsToCloses(dates, xlkR),
          SHY: returnsToCloses(dates, shyR),
          IEF: returnsToCloses(dates, iefR),
          TLT: returnsToCloses(dates, tltR),
        },
        navGbp: 100000,
        marketProxy: "SPY",
        enabledMacros: ["rates"],
        lookbackDays: 126,
      });

      expect(res.granularity).toBe("summary");
      expect(res.factors).toHaveLength(3);
      expect(res.industryBreakdown).toHaveLength(1);
      expect(res.industryBreakdown[0]!.etf).toBe("XLK");
      expect(res.industryBreakdown[0]!.beta).not.toBeNull();
      expect(res.ratesBreakdown.map((r) => r.etf)).toEqual(["SHY", "IEF", "TLT"]);
    });
  });

  describe("parseYahooChartSeries", () => {
    it("parses adjclose preferring over close, filters nulls, sorts ascending", () => {
      const payload = {
        chart: {
          result: [
            {
              timestamp: [1735862400, 1735776000, 1735948800, 1736035200],
              indicators: {
                adjclose: [{ adjclose: [102.5, 100.0, null, -5] }],
                quote: [{ close: [103, 101, 104, 105] }],
              },
            },
          ],
        },
      };
      const pts = parseYahooChartSeries(payload);
      expect(pts).toEqual([
        { date: "2025-01-02", close: 100.0 },
        { date: "2025-01-03", close: 102.5 },
      ]);
    });
  });

  describe("evaluateStress live sector priority", () => {
    it("uses live sector/industry before falling back to TECH_SYMBOLS", () => {
      const tech = STRESS_SCENARIOS.find((s) => s.id === "tech_m25")!;
      const positions: RiskPositionInput[] = [
        // Live non-tech sector overrides TECH_SYMBOLS
        { symbol: "AMZN", name: "Amazon", sector: "Consumer Cyclical", currency: "USD", quantity: 10, marketValueGbp: 10000 },
        // Live tech sector applies tech shock even if not in TECH_SYMBOLS
        { symbol: "NEWAI", name: "New Corp", sector: "Technology", currency: "USD", quantity: 10, marketValueGbp: 10000 },
        // Missing live sector falls back to TECH_SYMBOLS
        { symbol: "NVDA", name: "NVIDIA", currency: "USD", quantity: 10, marketValueGbp: 10000 },
      ];
      const out = evaluateStress(positions, tech);
      expect(out.positions.find((p) => p.symbol === "AMZN")!.equityImpactGbp).toBeCloseTo(-800, 4);
      expect(out.positions.find((p) => p.symbol === "NEWAI")!.equityImpactGbp).toBeCloseTo(-2500, 4);
      expect(out.positions.find((p) => p.symbol === "NVDA")!.equityImpactGbp).toBeCloseTo(-2500, 4);
    });
  });
});
