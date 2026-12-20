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
export type FactorGranularity = "summary" | "detailed";

export const MARKET_PROXIES: readonly MarketProxy[] = ["SPY", "VTI", "QQQ"];

export interface RateTenorMeta {
  key: string;
  etf: string;
  label: string;
  shortLabel: string;
}

export const RATE_TENORS: readonly RateTenorMeta[] = [
  { key: "rates_shy", etf: "SHY", label: "1–3Y Front-End", shortLabel: "SHY 1-3Y" },
  { key: "rates_ief", etf: "IEF", label: "7–10Y Belly", shortLabel: "IEF 7-10Y" },
  { key: "rates_tlt", etf: "TLT", label: "20Y+ Long End", shortLabel: "TLT 20Y+" },
];

export const DETAILED_RATE_SYMBOLS: readonly string[] = ["SHY", "IEF", "TLT", "^TNX"];

export const SECTOR_ETF_NAMES: Record<string, string> = {
  XLK: "Technology",
  SMH: "Semiconductors",
  XLF: "Financials",
  XLV: "Healthcare",
  XLE: "Energy",
  XLI: "Industrials",
  XLY: "Consumer Cyclical",
  XLP: "Consumer Defensive",
  XLU: "Utilities",
  XLRE: "Real Estate",
  XLB: "Basic Materials",
  XLC: "Communication Services",
  IWM: "Broad / Other",
};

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
    description: "US Treasury curve (SHY 1–3Y, IEF 7–10Y, TLT 20Y+; ^TNX fallback)",
    symbols: ["SHY", "IEF", "TLT", "^TNX"],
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

export interface IndustryFactorRow {
  sector: string;
  etf: string;
  weightPct: number;
  beta: number | null;
  tStat: number | null;
  volContribPct: number | null;
  varSharePct: number | null;
  holdingCount: number;
}

export interface RateFactorRow {
  key: string;
  etf: string;
  label: string;
  beta: number | null;
  tStat: number | null;
  varSharePct: number | null;
  volContribPct: number | null;
}

export interface FactorModelResult {
  granularity: FactorGranularity;
  marketProxy: MarketProxy;
  lookbackDays: number;
  observations: number;
  dates: string[];
  factors: ActiveFactorDef[];
  unavailableMacros: MacroFactorKey[];
  ratesSource: "TLT" | "^TNX" | null;
  portfolio: FactorRegressionSummary | null;
  /** Daily portfolio returns aligned with `dates`. */
  portfolioReturns: number[];
  /** Demeaned orthogonalised portfolio factor series (aligned with `factors` and `dates`). */
  orthogonalSeries: number[][];
  /** Un-demeaned orthogonalised factor-mimicking portfolio returns (aligned with `factors` and `dates`). */
  factorPortfolioReturns: number[][];
  /** Pairwise correlation matrix of orthogonalised portfolio factors (diag = 1, off-diag ~ 0). */
  correlations: number[][];
  /** Max absolute off-diagonal correlation across orthogonalised factors. */
  maxOffDiagCorr: number;
  /** Gram-Schmidt projection loadings matrix from raw factors onto orthogonal basis. */
  projectionLoadings: number[][];
  /** 60D rolling portfolio factor betas. */
  rollingWindow: number;
  rolling: RollingBetaPoint[];
  /** Per-industry orthogonal betas & variance/volatility contribution breakdown. */
  industryBreakdown: IndustryFactorRow[];
  /** Per-tenor Treasury curve & rates orthogonal beta breakdown. */
  ratesBreakdown: RateFactorRow[];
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
  /** Defaults to `"summary"` for backward compatibility with existing callers. */
  granularity?: FactorGranularity;
}

function defaultFactorKinds(count: number): FactorKind[] {
  const kinds: FactorKind[] = [];
  for (let k = 0; k < count; k++) {
    kinds.push(k === 0 ? "market" : k === 1 ? "industry" : "macro");
  }
  return kinds;
}

function aggregateVarByKind(
  factorVarPcts: readonly number[],
  factorKinds: readonly FactorKind[],
): { marketVarPct: number; industryVarPct: number; macroVarPct: number } {
  let marketVarPct = 0;
  let industryVarPct = 0;
  let macroVarPct = 0;
  for (let k = 0; k < factorVarPcts.length; k++) {
    const kind = factorKinds[k] ?? "macro";
    const pct = factorVarPcts[k] ?? 0;
    if (kind === "market") marketVarPct += pct;
    else if (kind === "industry") industryVarPct += pct;
    else macroVarPct += pct;
  }
  return { marketVarPct, industryVarPct, macroVarPct };
}

/**
 * Builds un-demeaned orthogonalised factor-mimicking portfolio returns from raw returns
 * and Gram-Schmidt projection loadings:
 *   f_perp[0][t] = raw[0][t]
 *   f_perp[i][t] = raw[i][t] - sum_{j < i} loadings[i][j] * f_perp[j][t]
 *
 * The demeaned version of f_perp[i] equals orthogonal[i] identically, so OLS betas
 * and pairwise correlations are unchanged while preserving each factor's mean return premium.
 */
export function buildOrthogonalFactorReturns(
  rawFactors: readonly (readonly number[])[],
  loadings: readonly (readonly number[])[],
): number[][] {
  const k = rawFactors.length;
  if (k === 0) return [];
  const n = rawFactors[0]!.length;
  const out: number[][] = [];
  for (let i = 0; i < k; i++) {
    const raw = rawFactors[i]!;
    if (i === 0) {
      out.push(raw.slice());
      continue;
    }
    const row = new Array<number>(n);
    const lRow = loadings[i] ?? [];
    for (let t = 0; t < n; t++) {
      let val = raw[t] ?? 0;
      for (let j = 0; j < i; j++) {
        val -= (lRow[j] ?? 0) * (out[j]?.[t] ?? 0);
      }
      row[t] = val;
    }
    out.push(row);
  }
  return out;
}

function summarizeOls(
  y: readonly number[],
  orthogonal: readonly (readonly number[])[],
  fit: OlsResult,
  factorKinds?: readonly FactorKind[],
): FactorRegressionSummary {
  const totalVarDaily = variance(y, 1);
  const idioVarDaily = variance(fit.residuals, 1);
  const factorVarsDaily = fit.betas.map((b, k) => b * b * variance(orthogonal[k]!, 1));
  const denom = totalVarDaily > 1e-18 ? totalVarDaily : 0;
  const factorVarPcts = factorVarsDaily.map((v) => (denom > 0 ? (v / denom) * 100 : 0));
  const idioVarPct = denom > 0 ? (idioVarDaily / denom) * 100 : 100;
  const kinds = factorKinds && factorKinds.length === factorVarPcts.length
    ? factorKinds
    : defaultFactorKinds(factorVarPcts.length);
  const { marketVarPct, industryVarPct, macroVarPct } = aggregateVarByKind(factorVarPcts, kinds);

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
  factorKinds?: readonly FactorKind[],
): {
  summary: FactorRegressionSummary;
  orthogonal: number[][];
  factorPortfolioReturns: number[][];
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

  const kinds = factorKinds && factorKinds.length === rawFactors.length
    ? factorKinds
    : defaultFactorKinds(rawFactors.length);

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
  const { marketVarPct, industryVarPct, macroVarPct } = aggregateVarByKind(factorVarPcts, kinds);

  let maxOffDiagCorr = 0;
  for (let i = 0; i < ortho.correlations.length; i++) {
    for (let j = i + 1; j < ortho.correlations.length; j++) {
      const c = Math.abs(ortho.correlations[i]?.[j] ?? 0);
      if (c > maxOffDiagCorr) maxOffDiagCorr = c;
    }
  }

  const factorPortfolioReturns = buildOrthogonalFactorReturns(rawFactors, ortho.loadings);

  return {
    summary:
      activeIdx.length === rawFactors.length
        ? summarizeOls(y, ortho.orthogonal, fit, kinds)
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
    factorPortfolioReturns,
    correlations: ortho.correlations,
    loadings: ortho.loadings,
    maxOffDiagCorr,
  };
}

function buildMacroReturnMaps(
  factorSeries: Record<string, DailyClosePoint[]>,
  enabledMacros: readonly MacroFactorKey[],
  granularity: FactorGranularity,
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
      if (granularity === "detailed") {
        let addedAnyTenor = false;
        for (const tenor of RATE_TENORS) {
          const tenorMap = toReturnMap(factorSeries[tenor.etf]);
          if (tenorMap.size >= 10) {
            addedAnyTenor = true;
            maps.push({
              def: {
                key: tenor.key,
                label: `${tenor.shortLabel} ⊥ Prior`,
                shortLabel: tenor.shortLabel,
                kind: "macro",
                sourceLabel: tenor.etf,
              },
              map: tenorMap,
            });
          }
        }
        if (addedAnyTenor) {
          ratesSource = "TLT";
          continue;
        }
        const tnx = toInvertedYieldChangeMap(factorSeries["^TNX"]);
        if (tnx.size >= 10) {
          ratesSource = "^TNX";
          maps.push({
            def: {
              key: "rates",
              label: "Rates ⊥ Prior",
              shortLabel: "Rates",
              kind: "macro",
              sourceLabel: "−Δ^TNX",
            },
            map: tnx,
          });
          continue;
        }
        unavailable.push("rates");
        continue;
      }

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
            label: maps.length > 0 || granularity === "detailed" ? "USD ⊥ Prior" : "USD ⊥ (M,I)",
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
            label: maps.length > 0 || granularity === "detailed" ? "Credit ⊥ Prior" : "Credit ⊥ (M,I)",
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

interface SectorGroupInfo {
  etf: string;
  sector: string;
  weightPct: number;
  absWeightPct: number;
  holdingCount: number;
}

function buildSectorGroups(
  posMeta: readonly { p: RiskPositionInput; etf: string; weight: number }[],
): SectorGroupInfo[] {
  const map = new Map<string, SectorGroupInfo>();
  for (const m of posMeta) {
    const existing = map.get(m.etf);
    const wPct = m.weight * 100;
    const label = SECTOR_ETF_NAMES[m.etf] ?? m.p.sector ?? "Broad / Other";
    if (existing) {
      existing.weightPct += wPct;
      existing.absWeightPct += Math.abs(wPct);
      existing.holdingCount += 1;
    } else {
      map.set(m.etf, {
        etf: m.etf,
        sector: label,
        weightPct: wPct,
        absWeightPct: Math.abs(wPct),
        holdingCount: 1,
      });
    }
  }
  return [...map.values()].sort((a, b) => {
    const diffAbs = Math.abs(b.weightPct) - Math.abs(a.weightPct);
    if (Math.abs(diffAbs) > 1e-9) return diffAbs;
    const diffGross = b.absWeightPct - a.absWeightPct;
    if (Math.abs(diffGross) > 1e-9) return diffGross;
    return a.etf.localeCompare(b.etf);
  });
}

function volContribFromVarShare(varSharePct: number, totalVolPct: number): number {
  return (varSharePct / 100) * totalVolPct;
}

/**
 * Full orthogonalised multi-factor risk model:
 *   - `"summary"` (default for backward compat):
 *       1. Market (SPY/VTI/QQQ)
 *       2. Industry ⊥ Market (weighted portfolio sector ETF composite)
 *       3. Macro ⊥ Prior (aggregate Rates TLT/^TNX, optional USD, Credit)
 *   - `"detailed"`:
 *       1. Market (SPY/VTI/QQQ)
 *       2. Each distinct portfolio sector/industry ETF ordered by |sector weight| descending
 *       3. Curve rates tenors (SHY 1–3Y, IEF 7–10Y, TLT 20Y+; ^TNX fallback) + optional USD, Credit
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
    granularity = "summary",
  } = input;

  const grossMv = positions.reduce((s, p) => s + Math.abs(p.marketValueGbp), 0);
  const effectiveNav = navGbp > 0 ? navGbp : grossMv;

  const marketMap = toReturnMap(factorSeries[marketProxy]);
  const { maps: macroEntries, unavailable: unavailableMacros, ratesSource } = buildMacroReturnMaps(
    factorSeries,
    enabledMacros,
    granularity,
  );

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

  const pricedForPort = posMeta.filter((m) => m.posMap.size >= 10 && Math.abs(m.weight) > 0);
  const allSectorGroups = buildSectorGroups(posMeta);
  const activeSectorGroups = buildSectorGroups(pricedForPort).filter((g) => {
    const m = etfReturnMaps.get(g.etf);
    return Boolean(m && m.size >= 10);
  });

  // Build portfolio-level factor definitions.
  const industryEntries: Array<{ def: ActiveFactorDef; etf: string; map: Map<string, number> }> =
    granularity === "detailed"
      ? activeSectorGroups.map((g) => ({
          def: {
            key: `ind_${g.etf.toLowerCase()}`,
            label: `${g.etf} ⊥ Prior`,
            shortLabel: g.etf,
            kind: "industry" as const,
            sourceLabel: g.etf,
          },
          etf: g.etf,
          map: etfReturnMaps.get(g.etf)!,
        }))
      : [];

  const factors: ActiveFactorDef[] = [
    {
      key: "market",
      label: `Market (${marketProxy})`,
      shortLabel: "Market",
      kind: "market",
      sourceLabel: marketProxy,
    },
    ...(granularity === "detailed"
      ? industryEntries.map((x) => x.def)
      : [
          {
            key: "industry",
            label: "Industry ⊥ Market",
            shortLabel: "Industry",
            kind: "industry" as const,
            sourceLabel: "Sector ETF",
          },
        ]),
    ...macroEntries.map((m) => m.def),
  ];

  // Per-holding regressions use [market, ownSectorEtf, ...macroEntries] so each holding
  // gets clean own-industry beta without overfitting unrelated portfolio sector ETFs.
  const holdingFactorKeys = ["market", "industry", ...macroEntries.map((m) => m.def.key)];
  const holdingFactorKinds: FactorKind[] = ["market", "industry", ...macroEntries.map((m) => m.def.kind)];

  const holdings: HoldingFactorRow[] = posMeta.map(({ p, sym, etf, posMap, weight }) => {
    const etfMap = etfReturnMaps.get(etf);
    const betaByKey: Record<string, number | null> = {};
    const tStatByKey: Record<string, number | null> = {};
    for (const key of holdingFactorKeys) {
      betaByKey[key] = null;
      tStatByKey[key] = null;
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
    if (dates.length <= holdingFactorKeys.length + 2) {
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

    const reg = runOrthogonalFactorRegression(y, rawFactors, holdingFactorKinds);
    if (reg) {
      holdingFactorKeys.forEach((key, idx) => {
        betaByKey[key] = reg.summary.betas[idx] ?? null;
        tStatByKey[key] = reg.summary.tStats[idx] ?? null;
      });
      if (granularity === "detailed") {
        betaByKey[`ind_${etf.toLowerCase()}`] = betaByKey["industry"] ?? null;
        tStatByKey[`ind_${etf.toLowerCase()}`] = tStatByKey["industry"] ?? null;
      }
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

  const emptyIndustryBreakdown: IndustryFactorRow[] = allSectorGroups.map((g) => ({
    sector: g.sector,
    etf: g.etf,
    weightPct: g.weightPct,
    beta: null,
    tStat: null,
    volContribPct: null,
    varSharePct: null,
    holdingCount: g.holdingCount,
  }));

  const emptyRatesBreakdown: RateFactorRow[] = [];
  for (const tenor of RATE_TENORS) {
    if (toReturnMap(factorSeries[tenor.etf]).size >= 10) {
      emptyRatesBreakdown.push({
        key: tenor.key,
        etf: tenor.etf,
        label: tenor.label,
        beta: null,
        tStat: null,
        varSharePct: null,
        volContribPct: null,
      });
    }
  }
  if (emptyRatesBreakdown.length === 0 && ratesSource === "^TNX") {
    emptyRatesBreakdown.push({
      key: "rates",
      etf: "^TNX",
      label: "10Y Yield (−Δ^TNX)",
      beta: null,
      tStat: null,
      varSharePct: null,
      volContribPct: null,
    });
  }

  // Portfolio composite returns & sector-ETF composite returns.
  if (pricedForPort.length === 0 || marketMap.size === 0) {
    return {
      granularity,
      marketProxy,
      lookbackDays,
      observations: 0,
      dates: [],
      factors,
      unavailableMacros,
      ratesSource,
      portfolio: null,
      portfolioReturns: [],
      orthogonalSeries: [],
      factorPortfolioReturns: [],
      correlations: [],
      maxOffDiagCorr: 0,
      projectionLoadings: [],
      rollingWindow,
      rolling: [],
      industryBreakdown: emptyIndustryBreakdown,
      ratesBreakdown: emptyRatesBreakdown,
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
    ...(granularity === "detailed"
      ? industryEntries.map((x) => x.map)
      : usedEtfs.map((e) => etfReturnMaps.get(e)!)),
    ...macroEntries.map((m) => m.map),
  ];
  const portDates = intersectDates(portMapsToAlign).slice(-lookbackDays);

  if (portDates.length <= factors.length + 2) {
    return {
      granularity,
      marketProxy,
      lookbackDays,
      observations: portDates.length,
      dates: portDates,
      factors,
      unavailableMacros,
      ratesSource,
      portfolio: null,
      portfolioReturns: [],
      orthogonalSeries: [],
      factorPortfolioReturns: [],
      correlations: [],
      maxOffDiagCorr: 0,
      projectionLoadings: [],
      rollingWindow,
      rolling: [],
      industryBreakdown: emptyIndustryBreakdown,
      ratesBreakdown: emptyRatesBreakdown,
      holdings,
    };
  }

  const portReturns = portDates.map((d) => {
    let r = 0;
    for (const m of pricedForPort) r += m.weight * (m.posMap.get(d) ?? 0);
    return r;
  });

  const marketSeries = portDates.map((d) => marketMap.get(d) ?? 0);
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

  const macroSeriesList = macroEntries.map((m) => portDates.map((d) => m.map.get(d) ?? 0));
  const rawPortFactors =
    granularity === "detailed"
      ? [
          marketSeries,
          ...industryEntries.map((x) => portDates.map((d) => x.map.get(d) ?? 0)),
          ...macroSeriesList,
        ]
      : [marketSeries, industryComposite, ...macroSeriesList];
  const portFactorKinds = factors.map((f) => f.kind);

  const portReg = runOrthogonalFactorRegression(portReturns, rawPortFactors, portFactorKinds);

  // Build per-industry breakdown (exact from regression in detailed mode; standalone M+ETF ⊥ M in summary mode).
  const portReturnMap = new Map<string, number>();
  for (let i = 0; i < portDates.length; i++) portReturnMap.set(portDates[i]!, portReturns[i]!);

  const industryBreakdown: IndustryFactorRow[] = allSectorGroups.map((g) => {
    if (granularity === "detailed" && portReg) {
      const fIdx = factors.findIndex((f) => f.key === `ind_${g.etf.toLowerCase()}`);
      if (fIdx >= 0) {
        const varSharePct = portReg.summary.decomp.factorVarPcts[fIdx] ?? 0;
        return {
          sector: g.sector,
          etf: g.etf,
          weightPct: g.weightPct,
          beta: portReg.summary.betas[fIdx] ?? null,
          tStat: portReg.summary.tStats[fIdx] ?? null,
          varSharePct,
          volContribPct: volContribFromVarShare(varSharePct, portReg.summary.decomp.totalVolPct),
          holdingCount: g.holdingCount,
        };
      }
    }

    const etfMap = etfReturnMaps.get(g.etf);
    if (etfMap && etfMap.size >= 10) {
      const aligned = intersectDates([portReturnMap, marketMap, etfMap]).slice(-lookbackDays);
      if (aligned.length > 5) {
        const subY = aligned.map((d) => portReturnMap.get(d) ?? 0);
        const subM = aligned.map((d) => marketMap.get(d) ?? 0);
        const subE = aligned.map((d) => etfMap.get(d) ?? 0);
        const subReg = runOrthogonalFactorRegression(subY, [subM, subE], ["market", "industry"]);
        if (subReg) {
          const varSharePct = subReg.summary.decomp.factorVarPcts[1] ?? 0;
          return {
            sector: g.sector,
            etf: g.etf,
            weightPct: g.weightPct,
            beta: subReg.summary.betas[1] ?? null,
            tStat: subReg.summary.tStats[1] ?? null,
            varSharePct,
            volContribPct: volContribFromVarShare(varSharePct, subReg.summary.decomp.totalVolPct),
            holdingCount: g.holdingCount,
          };
        }
      }
    }

    return {
      sector: g.sector,
      etf: g.etf,
      weightPct: g.weightPct,
      beta: null,
      tStat: null,
      varSharePct: null,
      volContribPct: null,
      holdingCount: g.holdingCount,
    };
  });

  // Build per-tenor rates breakdown (exact from regression in detailed mode; standalone in summary mode).
  const indCompMap = new Map<string, number>();
  for (let i = 0; i < portDates.length; i++) indCompMap.set(portDates[i]!, industryComposite[i]!);

  const ratesBreakdown: RateFactorRow[] = [];
  for (const tenor of RATE_TENORS) {
    if (granularity === "detailed" && portReg) {
      const fIdx = factors.findIndex((f) => f.key === tenor.key);
      if (fIdx >= 0) {
        const varSharePct = portReg.summary.decomp.factorVarPcts[fIdx] ?? 0;
        ratesBreakdown.push({
          key: tenor.key,
          etf: tenor.etf,
          label: tenor.label,
          beta: portReg.summary.betas[fIdx] ?? null,
          tStat: portReg.summary.tStats[fIdx] ?? null,
          varSharePct,
          volContribPct: volContribFromVarShare(varSharePct, portReg.summary.decomp.totalVolPct),
        });
        continue;
      }
    }

    // In summary mode, reuse the aggregate TLT factor if present; otherwise run standalone orthogonal tenor check.
    if (granularity === "summary" && tenor.etf === "TLT" && ratesSource === "TLT" && portReg) {
      const fIdx = factors.findIndex((f) => f.key === "rates");
      if (fIdx >= 0) {
        const varSharePct = portReg.summary.decomp.factorVarPcts[fIdx] ?? 0;
        ratesBreakdown.push({
          key: tenor.key,
          etf: tenor.etf,
          label: tenor.label,
          beta: portReg.summary.betas[fIdx] ?? null,
          tStat: portReg.summary.tStats[fIdx] ?? null,
          varSharePct,
          volContribPct: volContribFromVarShare(varSharePct, portReg.summary.decomp.totalVolPct),
        });
        continue;
      }
    }

    const tenorMap = toReturnMap(factorSeries[tenor.etf]);
    if (tenorMap.size >= 10) {
      const aligned = intersectDates([portReturnMap, marketMap, indCompMap, tenorMap]).slice(-lookbackDays);
      if (aligned.length > 6) {
        const subY = aligned.map((d) => portReturnMap.get(d) ?? 0);
        const subM = aligned.map((d) => marketMap.get(d) ?? 0);
        const subI = aligned.map((d) => indCompMap.get(d) ?? 0);
        const subT = aligned.map((d) => tenorMap.get(d) ?? 0);
        const subReg = runOrthogonalFactorRegression(subY, [subM, subI, subT], ["market", "industry", "macro"]);
        if (subReg) {
          const varSharePct = subReg.summary.decomp.factorVarPcts[2] ?? 0;
          ratesBreakdown.push({
            key: tenor.key,
            etf: tenor.etf,
            label: tenor.label,
            beta: subReg.summary.betas[2] ?? null,
            tStat: subReg.summary.tStats[2] ?? null,
            varSharePct,
            volContribPct: volContribFromVarShare(varSharePct, subReg.summary.decomp.totalVolPct),
          });
        }
      }
    }
  }

  if (ratesBreakdown.length === 0 && ratesSource === "^TNX" && portReg) {
    const fIdx = factors.findIndex((f) => f.key === "rates");
    if (fIdx >= 0) {
      const varSharePct = portReg.summary.decomp.factorVarPcts[fIdx] ?? 0;
      ratesBreakdown.push({
        key: "rates",
        etf: "^TNX",
        label: "10Y Yield (−Δ^TNX)",
        beta: portReg.summary.betas[fIdx] ?? null,
        tStat: portReg.summary.tStats[fIdx] ?? null,
        varSharePct,
        volContribPct: volContribFromVarShare(varSharePct, portReg.summary.decomp.totalVolPct),
      });
    }
  }

  // Rolling 60D portfolio factor betas.
  const rolling: RollingBetaPoint[] = [];
  if (portDates.length >= rollingWindow && rollingWindow > factors.length + 2) {
    for (let end = rollingWindow; end <= portDates.length; end++) {
      const start = end - rollingWindow;
      const ySlice = portReturns.slice(start, end);
      const fSlices = rawPortFactors.map((f) => f.slice(start, end));
      const winReg = runOrthogonalFactorRegression(ySlice, fSlices, portFactorKinds);
      if (!winReg) continue;
      rolling.push({
        date: portDates[end - 1]!,
        betas: winReg.summary.betas,
        r2: winReg.summary.r2,
      });
    }
  }

  return {
    granularity,
    marketProxy,
    lookbackDays,
    observations: portDates.length,
    dates: portDates,
    factors,
    unavailableMacros,
    ratesSource,
    portfolio: portReg?.summary ?? null,
    portfolioReturns: portReturns,
    orthogonalSeries: portReg?.orthogonal ?? [],
    factorPortfolioReturns: portReg?.factorPortfolioReturns ?? [],
    correlations: portReg?.correlations ?? [],
    maxOffDiagCorr: portReg?.maxOffDiagCorr ?? 0,
    projectionLoadings: portReg?.loadings ?? [],
    rollingWindow,
    rolling,
    industryBreakdown,
    ratesBreakdown,
    holdings,
  };
}
