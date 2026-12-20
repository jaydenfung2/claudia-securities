import {
  gramSchmidtOrthogonalise,
  ols,
  stdDev,
  variance,
  type OlsResult,
} from "@shared/math/linalg";
import type { DailyClosePoint, RiskPositionInput } from "./types";

const TRADING_DAYS = 252;
export const DEFAULT_ROLLING_WINDOW = 60;
export const FALLBACK_SECTOR_ETF = "IWM";

export type MarketProxy = "SPY" | "VTI" | "QQQ";
export type MacroFactorKey = "rates" | "usd" | "credit";

export const MARKET_PROXIES: readonly MarketProxy[] = ["SPY", "VTI", "QQQ"];

export const SECTOR_ETF_MAP: Record<string, string> = {
  Technology: "XLK",
  Semiconductors: "SMH",
  Financials: "XLF",
  Healthcare: "XLV",
  Energy: "XLE",
  Industrials: "XLI",
  "Consumer Cyclical": "XLY",
  "Consumer Defensive": "XLP",
  Utilities: "XLU",
  "Real Estate": "XLRE",
  "Basic Materials": "XLB",
  "Communication Services": "XLC",
};

const SECTOR_ALIASES: Record<string, string> = {
  "financial services": "Financials",
  financials: "Financials",
  "health care": "Healthcare",
  healthcare: "Healthcare",
  "information technology": "Technology",
  technology: "Technology",
  materials: "Basic Materials",
  "basic materials": "Basic Materials",
  "consumer discretionary": "Consumer Cyclical",
  "consumer cyclical": "Consumer Cyclical",
  "consumer staples": "Consumer Defensive",
  "consumer defensive": "Consumer Defensive",
  "communication services": "Communication Services",
  communications: "Communication Services",
  communication: "Communication Services",
  energy: "Energy",
  industrials: "Industrials",
  utilities: "Utilities",
  "real estate": "Real Estate",
};

export const MACRO_FACTOR_META: Record<
  MacroFactorKey,
  { label: string; shortLabel: string; description: string; symbols: readonly string[] }
> = {
  rates: {
    label: "Rates ⊥ (M,I)",
    shortLabel: "Rates",
    description: "US 10Y Rates (TLT return, or inverted ^TNX yield change fallback)",
    symbols: ["TLT", "^TNX"],
  },
  usd: {
    label: "USD ⊥ (M,I,…)",
    shortLabel: "USD",
    description: "US Dollar Index (DX-Y.NYB)",
    symbols: ["DX-Y.NYB"],
  },
  credit: {
    label: "Credit ⊥ (M,I,…)",
    shortLabel: "Credit",
    description: "Credit spread proxy (HYG − LQD return)",
    symbols: ["HYG", "LQD"],
  },
};

/** Maps Yahoo Finance sector & industry strings to the best-matching US sector ETF. */
export function resolveSectorEtf(sector?: string | null, industry?: string | null): string {
  if (industry && /semiconductor/i.test(industry)) {
    return SECTOR_ETF_MAP["Semiconductors"]!;
  }
  if (sector) {
    const trimmed = sector.trim();
    const direct = SECTOR_ETF_MAP[trimmed];
    if (direct) return direct;
    const canonical = SECTOR_ALIASES[trimmed.toLowerCase()];
    if (canonical && SECTOR_ETF_MAP[canonical]) return SECTOR_ETF_MAP[canonical]!;
    if (/semiconductor/i.test(trimmed)) return SECTOR_ETF_MAP["Semiconductors"]!;
  }
  return FALLBACK_SECTOR_ETF;
}

/** Converts ascending close points to a Map<date, simple daily return>. */
export function toReturnMap(points: readonly DailyClosePoint[] | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (!points || points.length < 2) return out;
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (!prev || !cur) continue;
    if (
      prev.close > 0 &&
      cur.close > 0 &&
      Number.isFinite(prev.close) &&
      Number.isFinite(cur.close)
    ) {
      out.set(cur.date, (cur.close - prev.close) / prev.close);
    }
  }
  return out;
}

/**
 * Converts a yield level series (e.g. ^TNX in %) into an inverted bond-price-like daily change
 * so rising prices / falling yields are positive (matching TLT return sign convention).
 */
export function toInvertedYieldChangeMap(
  points: readonly DailyClosePoint[] | undefined,
): Map<string, number> {
  const out = new Map<string, number>();
  if (!points || points.length < 2) return out;
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (!prev || !cur) continue;
    if (Number.isFinite(prev.close) && Number.isFinite(cur.close)) {
      out.set(cur.date, -(cur.close - prev.close) / 100);
    }
  }
  return out;
}

function intersectDates(maps: readonly Map<string, number>[]): string[] {
  if (maps.length === 0) return [];
  const first = maps[0]!;
  const out: string[] = [];
  for (const date of first.keys()) {
    let ok = true;
    for (let i = 1; i < maps.length; i++) {
      if (!maps[i]!.has(date)) {
        ok = false;
        break;
      }
    }
    if (ok) out.push(date);
  }
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

/**
 * Parses a Yahoo Finance `/v8/finance/chart/` JSON payload into ascending DailyClosePoints.
 */
export function parseYahooChartSeries(raw: unknown): DailyClosePoint[] {
  const result = (
    raw as {
      chart?: {
        result?: Array<{
          timestamp?: unknown[];
          indicators?: {
            adjclose?: Array<{ adjclose?: unknown[] }>;
            quote?: Array<{ close?: unknown[] }>;
          };
        }> | null;
      };
    } | null
  )?.chart?.result?.[0];
  if (!result) return [];
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const adjCloses = result.indicators?.adjclose?.[0]?.adjclose;
  const rawCloses = result.indicators?.quote?.[0]?.close;
  const closes = Array.isArray(adjCloses) && adjCloses.length > 0 ? adjCloses : rawCloses;
  if (!Array.isArray(closes) || timestamps.length === 0) return [];

  const byDate = new Map<string, number>();
  const len = Math.min(timestamps.length, closes.length);
  for (let i = 0; i < len; i++) {
    const ts = Number(timestamps[i]);
    const close = Number(closes[i]);
    if (!Number.isFinite(ts) || !Number.isFinite(close) || close <= 0) continue;
    const date = new Date(ts * 1000).toISOString().slice(0, 10);
    byDate.set(date, close);
  }
  return [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, close]) => ({ date, close }));
}

export type FactorKind = "market" | "industry" | "macro";

export interface ActiveFactorDef {
  key: string;
  label: string;
  shortLabel: string;
  kind: FactorKind;
  sourceLabel: string;
}

export interface VarianceDecomp {
  /** Annualised total volatility (%). */
  totalVolPct: number;
  /** Annualised idiosyncratic volatility (%). */
  idioVolPct: number;
  /** Daily sample variance of y (ddof = 1). */
  totalVarDaily: number;
  /** Daily sample variance explained by each orthogonal factor (ddof = 1). */
  factorVarsDaily: number[];
  /** Daily sample variance of residuals (ddof = 1). */
  idioVarDaily: number;
  /** Exact % share of total variance for each orthogonal factor (aligned with factorDefs). */
  factorVarPcts: number[];
  marketVarPct: number;
  industryVarPct: number;
  macroVarPct: number;
  factorTotalVarPct: number;
  idioVarPct: number;
}

export interface FactorRegressionSummary {
  n: number;
  /** Annualised alpha (%). */
  alphaAnnPct: number;
  alphaDaily: number;
  alphaSe: number;
  alphaT: number;
  betas: number[];
  se: number[];
  tStats: number[];
  r2: number;
  adjR2: number;
  decomp: VarianceDecomp;
}

export interface HoldingFactorRow {
  symbol: string;
  name: string;
  sector: string | null;
  industry: string | null;
  sectorEtf: string;
  weightPct: number;
  marketValueGbp: number;
  observations: number;
  regression: FactorRegressionSummary | null;
  /** Map from factor key (e.g. "market", "industry", "rates", "usd", "credit") to beta. */
  betaByKey: Record<string, number | null>;
  /** Map from factor key to t-stat. */
  tStatByKey: Record<string, number | null>;
}

export interface RollingBetaPoint {
  date: string;
  /** Aligned with `factors`. */
  betas: number[];
  r2: number;
}

export interface FactorModelResult {
  marketProxy: MarketProxy;
  lookbackDays: number;
  observations: number;
  dates: string[];
  factors: ActiveFactorDef[];
  unavailableMacros: MacroFactorKey[];
  ratesSource: "TLT" | "^TNX" | null;
  portfolio: FactorRegressionSummary | null;
  /** Pairwise correlation matrix of orthogonalised portfolio factors (diag = 1, off-diag ~ 0). */
  correlations: number[][];
  /** Max absolute off-diagonal correlation across orthogonalised factors. */
  maxOffDiagCorr: number;
  /** Gram-Schmidt projection loadings matrix from raw factors onto orthogonal basis. */
  projectionLoadings: number[][];
  /** 60D rolling portfolio factor betas. */
  rollingWindow: number;
  rolling: RollingBetaPoint[];
  holdings: HoldingFactorRow[];
}

export interface FactorModelInput {
  positions: RiskPositionInput[];
  positionSeries: Record<string, DailyClosePoint[]>;
  factorSeries: Record<string, DailyClosePoint[]>;
  navGbp: number;
  marketProxy: MarketProxy;
  enabledMacros: readonly MacroFactorKey[];
  lookbackDays: number;
  rollingWindow?: number;
}

function summarizeOls(y: readonly number[], orthogonal: readonly (readonly number[])[], fit: OlsResult): FactorRegressionSummary {
  const totalVarDaily = variance(y, 1);
  const idioVarDaily = variance(fit.residuals, 1);
  const factorVarsDaily = fit.betas.map((b, k) => b * b * variance(orthogonal[k]!, 1));
  const denom = totalVarDaily > 1e-18 ? totalVarDaily : 0;
  const factorVarPcts = factorVarsDaily.map((v) => (denom > 0 ? (v / denom) * 100 : 0));
  const idioVarPct = denom > 0 ? (idioVarDaily / denom) * 100 : 100;
  const marketVarPct = factorVarPcts[0] ?? 0;
  const industryVarPct = factorVarPcts[1] ?? 0;
  let macroVarPct = 0;
  for (let k = 2; k < factorVarPcts.length; k++) macroVarPct += factorVarPcts[k] ?? 0;

  return {
    n: fit.n,
    alphaDaily: fit.alpha,
    alphaAnnPct: fit.alpha * TRADING_DAYS * 100,
    alphaSe: fit.alphaSe,
    alphaT: fit.alphaT,
    betas: fit.betas,
    se: fit.se,
    tStats: fit.tStats,
    r2: fit.r2,
    adjR2: fit.adjR2,
    decomp: {
      totalVolPct: stdDev(y, 1) * Math.sqrt(TRADING_DAYS) * 100,
      idioVolPct: stdDev(fit.residuals, 1) * Math.sqrt(TRADING_DAYS) * 100,
      totalVarDaily,
      factorVarsDaily,
      idioVarDaily,
      factorVarPcts,
      marketVarPct,
      industryVarPct,
      macroVarPct,
      factorTotalVarPct: marketVarPct + industryVarPct + macroVarPct,
      idioVarPct,
    },
  };
}

/**
 * Computes an orthogonalised factor regression directly from aligned return arrays.
 * Exported for exact mathematical unit tests (beta recovery, orthogonality, additivity).
 */
export function runOrthogonalFactorRegression(
  y: readonly number[],
  rawFactors: readonly (readonly number[])[],
): {
  summary: FactorRegressionSummary;
  orthogonal: number[][];
  correlations: number[][];
  loadings: number[][];
  maxOffDiagCorr: number;
} | null {
  if (y.length === 0 || rawFactors.length === 0) return null;
  const n = y.length;
  for (const f of rawFactors) {
    if (f.length !== n) return null;
  }
  if (n <= rawFactors.length + 2) return null;

  const ortho = gramSchmidtOrthogonalise(rawFactors);
  // Filter degenerate zero-variance orthogonal columns before OLS so rank-deficient ETF pairs don't blow up.
  const activeIdx: number[] = [];
  for (let k = 0; k < ortho.orthogonal.length; k++) {
    if (variance(ortho.orthogonal[k]!, 1) > 1e-18) activeIdx.push(k);
  }
  if (activeIdx.length === 0) return null;

  const activeCols = activeIdx.map((k) => ortho.orthogonal[k]!);
  const fit = ols(y, activeCols, true);
  if (!fit) return null;

  // Map back onto full factor indices (0 beta / 0 SE / 0 tStat for any degenerate factor).
  const fullBetas = new Array<number>(rawFactors.length).fill(0);
  const fullSe = new Array<number>(rawFactors.length).fill(0);
  const fullT = new Array<number>(rawFactors.length).fill(0);
  const fullFactorVars = new Array<number>(rawFactors.length).fill(0);
  const totalVarDaily = variance(y, 1);
  const idioVarDaily = variance(fit.residuals, 1);

  activeIdx.forEach((origIdx, j) => {
    const b = fit.betas[j] ?? 0;
    fullBetas[origIdx] = b;
    fullSe[origIdx] = fit.se[j] ?? 0;
    fullT[origIdx] = fit.tStats[j] ?? 0;
    fullFactorVars[origIdx] = b * b * variance(ortho.orthogonal[origIdx]!, 1);
  });

  const denom = totalVarDaily > 1e-18 ? totalVarDaily : 0;
  const factorVarPcts = fullFactorVars.map((v) => (denom > 0 ? (v / denom) * 100 : 0));
  const idioVarPct = denom > 0 ? (idioVarDaily / denom) * 100 : 100;
  const marketVarPct = factorVarPcts[0] ?? 0;
  const industryVarPct = factorVarPcts[1] ?? 0;
  let macroVarPct = 0;
  for (let k = 2; k < factorVarPcts.length; k++) macroVarPct += factorVarPcts[k] ?? 0;

  let maxOffDiagCorr = 0;
  for (let i = 0; i < ortho.correlations.length; i++) {
    for (let j = i + 1; j < ortho.correlations.length; j++) {
      const c = Math.abs(ortho.correlations[i]?.[j] ?? 0);
      if (c > maxOffDiagCorr) maxOffDiagCorr = c;
    }
  }

  return {
    summary:
      activeIdx.length === rawFactors.length
        ? summarizeOls(y, ortho.orthogonal, fit)
        : {
            n: fit.n,
            alphaDaily: fit.alpha,
            alphaAnnPct: fit.alpha * TRADING_DAYS * 100,
            alphaSe: fit.alphaSe,
            alphaT: fit.alphaT,
            betas: fullBetas,
            se: fullSe,
            tStats: fullT,
            r2: fit.r2,
            adjR2: fit.adjR2,
            decomp: {
              totalVolPct: stdDev(y, 1) * Math.sqrt(TRADING_DAYS) * 100,
              idioVolPct: stdDev(fit.residuals, 1) * Math.sqrt(TRADING_DAYS) * 100,
              totalVarDaily,
              factorVarsDaily: fullFactorVars,
              idioVarDaily,
              factorVarPcts,
              marketVarPct,
              industryVarPct,
              macroVarPct,
              factorTotalVarPct: marketVarPct + industryVarPct + macroVarPct,
              idioVarPct,
            },
          },
    orthogonal: ortho.orthogonal,
    correlations: ortho.correlations,
    loadings: ortho.loadings,
    maxOffDiagCorr,
  };
}

function buildMacroReturnMaps(
  factorSeries: Record<string, DailyClosePoint[]>,
  enabledMacros: readonly MacroFactorKey[],
): {
  maps: Array<{ def: ActiveFactorDef; map: Map<string, number> }>;
  unavailable: MacroFactorKey[];
  ratesSource: "TLT" | "^TNX" | null;
} {
  const maps: Array<{ def: ActiveFactorDef; map: Map<string, number> }> = [];
  const unavailable: MacroFactorKey[] = [];
  let ratesSource: "TLT" | "^TNX" | null = null;

  for (const key of enabledMacros) {
    if (key === "rates") {
      const tlt = toReturnMap(factorSeries["TLT"]);
      if (tlt.size >= 10) {
        ratesSource = "TLT";
        maps.push({
          def: {
            key: "rates",
            label: "Rates ⊥ (M,I)",
            shortLabel: "Rates",
            kind: "macro",
            sourceLabel: "TLT",
          },
          map: tlt,
        });
        continue;
      }
      const tnx = toInvertedYieldChangeMap(factorSeries["^TNX"]);
      if (tnx.size >= 10) {
        ratesSource = "^TNX";
        maps.push({
          def: {
            key: "rates",
            label: "Rates ⊥ (M,I)",
            shortLabel: "Rates",
            kind: "macro",
            sourceLabel: "−Δ^TNX",
          },
          map: tnx,
        });
        continue;
      }
      unavailable.push("rates");
    } else if (key === "usd") {
      const dxy = toReturnMap(factorSeries["DX-Y.NYB"]);
      if (dxy.size >= 10) {
        maps.push({
          def: {
            key: "usd",
            label: maps.length > 0 ? "USD ⊥ Prior" : "USD ⊥ (M,I)",
            shortLabel: "USD",
            kind: "macro",
            sourceLabel: "DX-Y.NYB",
          },
          map: dxy,
        });
      } else {
        unavailable.push("usd");
      }
    } else if (key === "credit") {
      const hyg = toReturnMap(factorSeries["HYG"]);
      const lqd = toReturnMap(factorSeries["LQD"]);
      const common = intersectDates([hyg, lqd]);
      if (common.length >= 10) {
        const diff = new Map<string, number>();
        for (const d of common) diff.set(d, (hyg.get(d) ?? 0) - (lqd.get(d) ?? 0));
        maps.push({
          def: {
            key: "credit",
            label: maps.length > 0 ? "Credit ⊥ Prior" : "Credit ⊥ (M,I)",
            shortLabel: "Credit",
            kind: "macro",
            sourceLabel: "HYG−LQD",
          },
          map: diff,
        });
      } else {
        unavailable.push("credit");
      }
    }
  }

  return { maps, unavailable, ratesSource };
}

/**
 * Full orthogonalised multi-factor risk model:
 *   1. Market (US): SPY (or VTI / QQQ)
 *   2. Industry ⊥ Market: weighted portfolio sector ETF composite (portfolio) / holding ETF (single-name)
 *   3. Macro ⊥ (Market, Industry, prior Macros): Rates, USD, Credit
 */
export function computeFactorModel(input: FactorModelInput): FactorModelResult {
  const {
    positions,
    positionSeries,
    factorSeries,
    navGbp,
    marketProxy,
    enabledMacros,
    lookbackDays,
    rollingWindow = DEFAULT_ROLLING_WINDOW,
  } = input;

  const grossMv = positions.reduce((s, p) => s + Math.abs(p.marketValueGbp), 0);
  const effectiveNav = navGbp > 0 ? navGbp : grossMv;

  const marketMap = toReturnMap(factorSeries[marketProxy]);
  const { maps: macroEntries, unavailable: unavailableMacros, ratesSource } = buildMacroReturnMaps(
    factorSeries,
    enabledMacros,
  );

  const factors: ActiveFactorDef[] = [
    {
      key: "market",
      label: `Market (${marketProxy})`,
      shortLabel: "Market",
      kind: "market",
      sourceLabel: marketProxy,
    },
    {
      key: "industry",
      label: "Industry ⊥ Market",
      shortLabel: "Industry",
      kind: "industry",
      sourceLabel: "Sector ETF",
    },
    ...macroEntries.map((m) => m.def),
  ];

  // Precompute return maps per position and per mapped sector ETF.
  const etfReturnMaps = new Map<string, Map<string, number>>();
  const posMeta = positions.map((p) => {
    const sym = p.symbol.toUpperCase();
    const etf = resolveSectorEtf(p.sector, p.industry);
    if (!etfReturnMaps.has(etf)) {
      etfReturnMaps.set(etf, toReturnMap(factorSeries[etf]));
    }
    const posMap = toReturnMap(positionSeries[p.symbol] ?? positionSeries[sym]);
    const weight = effectiveNav > 0 ? p.marketValueGbp / effectiveNav : 0;
    return { p, sym, etf, posMap, weight };
  });

  // Per-holding regressions (each aligned independently so a short-history IPO doesn't shrink the whole book).
  const holdings: HoldingFactorRow[] = posMeta.map(({ p, sym, etf, posMap, weight }) => {
    const etfMap = etfReturnMaps.get(etf);
    const betaByKey: Record<string, number | null> = {};
    const tStatByKey: Record<string, number | null> = {};
    for (const f of factors) {
      betaByKey[f.key] = null;
      tStatByKey[f.key] = null;
    }

    if (posMap.size === 0 || marketMap.size === 0) {
      return {
        symbol: sym,
        name: p.name ?? sym,
        sector: p.sector ?? null,
        industry: p.industry ?? null,
        sectorEtf: etf,
        weightPct: weight * 100,
        marketValueGbp: p.marketValueGbp,
        observations: 0,
        regression: null,
        betaByKey,
        tStatByKey,
      };
    }

    const useEtfMap = etfMap && etfMap.size >= 10 ? etfMap : marketMap;
    const mapsToAlign = [posMap, marketMap, useEtfMap, ...macroEntries.map((m) => m.map)];
    const dates = intersectDates(mapsToAlign).slice(-lookbackDays);
    if (dates.length <= factors.length + 2) {
      return {
        symbol: sym,
        name: p.name ?? sym,
        sector: p.sector ?? null,
        industry: p.industry ?? null,
        sectorEtf: etf,
        weightPct: weight * 100,
        marketValueGbp: p.marketValueGbp,
        observations: dates.length,
        regression: null,
        betaByKey,
        tStatByKey,
      };
    }

    const y = dates.map((d) => posMap.get(d) ?? 0);
    const rawFactors: number[][] = [
      dates.map((d) => marketMap.get(d) ?? 0),
      dates.map((d) => useEtfMap.get(d) ?? 0),
      ...macroEntries.map((m) => dates.map((d) => m.map.get(d) ?? 0)),
    ];

    const reg = runOrthogonalFactorRegression(y, rawFactors);
    if (reg) {
      factors.forEach((f, idx) => {
        betaByKey[f.key] = reg.summary.betas[idx] ?? null;
        tStatByKey[f.key] = reg.summary.tStats[idx] ?? null;
      });
    }

    return {
      symbol: sym,
      name: p.name ?? sym,
      sector: p.sector ?? null,
      industry: p.industry ?? null,
      sectorEtf: etf,
      weightPct: weight * 100,
      marketValueGbp: p.marketValueGbp,
      observations: dates.length,
      regression: reg?.summary ?? null,
      betaByKey,
      tStatByKey,
    };
  });

  holdings.sort((a, b) => Math.abs(b.weightPct) - Math.abs(a.weightPct));

  // Portfolio composite returns & sector-ETF composite returns.
  const pricedForPort = posMeta.filter((m) => m.posMap.size >= 10 && Math.abs(m.weight) > 0);
  if (pricedForPort.length === 0 || marketMap.size === 0) {
    return {
      marketProxy,
      lookbackDays,
      observations: 0,
      dates: [],
      factors,
      unavailableMacros,
      ratesSource,
      portfolio: null,
      correlations: [],
      maxOffDiagCorr: 0,
      projectionLoadings: [],
      rollingWindow,
      rolling: [],
      holdings,
    };
  }

  // Unique sector ETFs used by priced holdings that have history.
  const usedEtfs: string[] = [];
  const seenEtf = new Set<string>();
  for (const m of pricedForPort) {
    const etfMap = etfReturnMaps.get(m.etf);
    if (etfMap && etfMap.size >= 10 && !seenEtf.has(m.etf)) {
      seenEtf.add(m.etf);
      usedEtfs.push(m.etf);
    }
  }

  const portMapsToAlign = [
    marketMap,
    ...pricedForPort.map((m) => m.posMap),
    ...usedEtfs.map((e) => etfReturnMaps.get(e)!),
    ...macroEntries.map((m) => m.map),
  ];
  const portDates = intersectDates(portMapsToAlign).slice(-lookbackDays);

  if (portDates.length <= factors.length + 2) {
    return {
      marketProxy,
      lookbackDays,
      observations: portDates.length,
      dates: portDates,
      factors,
      unavailableMacros,
      ratesSource,
      portfolio: null,
      correlations: [],
      maxOffDiagCorr: 0,
      projectionLoadings: [],
      rollingWindow,
      rolling: [],
      holdings,
    };
  }

  const portReturns = portDates.map((d) => {
    let r = 0;
    for (const m of pricedForPort) r += m.weight * (m.posMap.get(d) ?? 0);
    return r;
  });
  const industryComposite = portDates.map((d) => {
    let r = 0;
    let wtSum = 0;
    for (const m of pricedForPort) {
      const etfMap = etfReturnMaps.get(m.etf);
      if (!etfMap || etfMap.size < 10) continue;
      r += m.weight * (etfMap.get(d) ?? 0);
      wtSum += Math.abs(m.weight);
    }
    if (wtSum > 1e-12) return r / wtSum;
    return marketMap.get(d) ?? 0;
  });

  const marketSeries = portDates.map((d) => marketMap.get(d) ?? 0);
  const macroSeriesList = macroEntries.map((m) => portDates.map((d) => m.map.get(d) ?? 0));
  const rawPortFactors = [marketSeries, industryComposite, ...macroSeriesList];

  const portReg = runOrthogonalFactorRegression(portReturns, rawPortFactors);

  // Rolling 60D portfolio factor betas.
  const rolling: RollingBetaPoint[] = [];
  if (portDates.length >= rollingWindow && rollingWindow > factors.length + 2) {
    for (let end = rollingWindow; end <= portDates.length; end++) {
      const start = end - rollingWindow;
      const ySlice = portReturns.slice(start, end);
      const fSlices = rawPortFactors.map((f) => f.slice(start, end));
      const winReg = runOrthogonalFactorRegression(ySlice, fSlices);
      if (!winReg) continue;
      rolling.push({
        date: portDates[end - 1]!,
        betas: winReg.summary.betas,
        r2: winReg.summary.r2,
      });
    }
  }

  return {
    marketProxy,
    lookbackDays,
    observations: portDates.length,
    dates: portDates,
    factors,
    unavailableMacros,
    ratesSource,
    portfolio: portReg?.summary ?? null,
    correlations: portReg?.correlations ?? [],
    maxOffDiagCorr: portReg?.maxOffDiagCorr ?? 0,
    projectionLoadings: portReg?.loadings ?? [],
    rollingWindow,
    rolling,
    holdings,
  };
}
