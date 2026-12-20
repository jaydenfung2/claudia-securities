import type {
  DailyClosePoint,
  LimitBreach,
  LimitMetrics,
  LiquidityRow,
  LiquidityTier,
  PositionRiskRow,
  RiskLimit,
  RiskLimitMetric,
  RiskPositionInput,
  RiskSummary,
  StressPositionResult,
  StressResult,
  StressScenario,
  VarCvar,
} from "./types";

const TRADING_DAYS = 252;
const DEFAULT_RISK_FREE_RATE = 0.04;

const TECH_SYMBOLS = new Set([
  "AAPL",
  "MSFT",
  "NVDA",
  "AMD",
  "AVGO",
  "QCOM",
  "INTC",
  "META",
  "GOOGL",
  "GOOG",
  "AMZN",
  "NFLX",
  "ORCL",
  "CRM",
  "ADBE",
  "TSM",
  "ASML",
  "ARM",
  "MU",
  "AMAT",
  "LRCX",
  "KLAC",
  "SNPS",
  "CDNS",
  "PANW",
  "CRWD",
  "NOW",
  "PLTR",
  "SHOP",
  "SMCI",
  "MRVL",
  "TXN",
]);

export const STRESS_SCENARIOS: StressScenario[] = [
  {
    id: "gfc_2008",
    name: "2008 GFC",
    description: "Global equity drawdown -45%, USD strengthens +12% vs GBP, rates fall -200bps.",
    equityShockPct: -45,
    fxUsdGbpShockPct: 12,
    ratesShockBps: -200,
  },
  {
    id: "covid_2020",
    name: "2020 COVID Shock",
    description: "Sharp liquidity sell-off: equities -34%, tech -22%, USD/GBP +8%, rates -100bps.",
    equityShockPct: -34,
    techShockPct: -22,
    fxUsdGbpShockPct: 8,
    ratesShockBps: -100,
  },
  {
    id: "rates_2022",
    name: "2022 Rate Shock",
    description: "Inflation tightening: equities -20%, tech -33%, USD/GBP +11%, rates +300bps.",
    equityShockPct: -20,
    techShockPct: -33,
    fxUsdGbpShockPct: 11,
    ratesShockBps: 300,
  },
  {
    id: "tech_m25",
    name: "Tech -25%",
    description: "Sector-led tech de-rating: tech -25%, broader equities -8%, flat FX and rates.",
    equityShockPct: -8,
    techShockPct: -25,
    fxUsdGbpShockPct: 0,
    ratesShockBps: 0,
  },
  {
    id: "usdgbp_p10",
    name: "USD/GBP +10%",
    description: "US dollar strengthens 10% against sterling (boosts GBP value of USD assets).",
    equityShockPct: 0,
    fxUsdGbpShockPct: 10,
    ratesShockBps: 0,
  },
  {
    id: "usdgbp_m10",
    name: "USD/GBP -10%",
    description: "US dollar weakens 10% against sterling (reduces GBP value of USD assets).",
    equityShockPct: 0,
    fxUsdGbpShockPct: -10,
    ratesShockBps: 0,
  },
  {
    id: "rates_p200",
    name: "Rates +200bps",
    description: "Parallel +200bps yield shock; bonds lose duration impact and equities face multiple pressure.",
    equityShockPct: -6,
    techShockPct: -10,
    fxUsdGbpShockPct: 2,
    ratesShockBps: 200,
  },
];

function normalizeConfidence(confidence: number): number {
  const c = confidence > 1 ? confidence / 100 : confidence;
  return Math.min(0.9999, Math.max(0.5001, Number.isFinite(c) ? c : 0.95));
}

function mean(vals: readonly number[]): number {
  if (vals.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < vals.length; i++) s += vals[i] ?? 0;
  return s / vals.length;
}

/** Standard normal PDF. */
export function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

/** Inverse standard normal CDF (Peter Acklam rational approximation, max error < 1.15e-9). */
export function normInv(p: number): number {
  const prob = Math.min(1 - 1e-12, Math.max(1e-12, p));
  const a1 = -3.969683028665376e1;
  const a2 = 2.209460984245205e2;
  const a3 = -2.759285104469687e2;
  const a4 = 1.38357751867269e2;
  const a5 = -3.066479806614716e1;
  const a6 = 2.506628277459239;

  const b1 = -5.447609879822406e1;
  const b2 = 1.615858368580409e2;
  const b3 = -1.556989798598866e2;
  const b4 = 6.680131188771972e1;
  const b5 = -1.328068155288572e1;

  const c1 = -7.784894002430293e-3;
  const c2 = -3.223964580411365e-1;
  const c3 = -2.400758277161838;
  const c4 = -2.549732539343734;
  const c5 = 4.374664141464968;
  const c6 = 2.938163982698783;

  const d1 = 7.784695709041462e-3;
  const d2 = 3.224671290700398e-1;
  const d3 = 2.445134137142996;
  const d4 = 3.754408661907416;

  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  if (prob < pLow) {
    const q = Math.sqrt(-2 * Math.log(prob));
    return (
      (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
      ((((d1 * q + d2) * q + d3) * q + d4) * q + 1)
    );
  }
  if (prob <= pHigh) {
    const q = prob - 0.5;
    const r = q * q;
    return (
      ((((((a1 * r + a2) * r + a3) * r + a4) * r + a5) * r + a6) * q) /
      (((((b1 * r + b2) * r + b3) * r + b4) * r + b5) * r + 1)
    );
  }
  const q = Math.sqrt(-2 * Math.log(1 - prob));
  return -(
    (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
    ((((d1 * q + d2) * q + d3) * q + d4) * q + 1)
  );
}

/** Deterministic Mulberry32 PRNG returning floats in [0, 1). */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Aligns daily close series across symbols on their common return dates.
 * Returns symbols sorted alphabetically, ascending dates, and a matrix whose
 * rows correspond to symbols and columns correspond to simple daily returns.
 */
export function alignReturns(
  seriesBySymbol: Record<string, DailyClosePoint[]>,
): { dates: string[]; symbols: string[]; matrix: number[][] } {
  const entries: { symbol: string; map: Map<string, number> }[] = [];

  for (const symbol of Object.keys(seriesBySymbol).sort()) {
    const raw = seriesBySymbol[symbol];
    if (!raw || raw.length < 2) continue;
    const sorted = [...raw].sort((a, b) => a.date.localeCompare(b.date));
    const map = new Map<string, number>();
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const cur = sorted[i];
      if (!prev || !cur) continue;
      if (prev.close > 0 && cur.close > 0 && Number.isFinite(prev.close) && Number.isFinite(cur.close)) {
        map.set(cur.date, (cur.close - prev.close) / prev.close);
      }
    }
    if (map.size > 0) entries.push({ symbol, map });
  }

  if (entries.length === 0) return { dates: [], symbols: [], matrix: [] };

  const first = entries[0]!;
  let commonDates = [...first.map.keys()];
  for (let i = 1; i < entries.length; i++) {
    const m = entries[i]!.map;
    commonDates = commonDates.filter((d) => m.has(d));
  }
  commonDates.sort((a, b) => a.localeCompare(b));

  if (commonDates.length === 0) return { dates: [], symbols: [], matrix: [] };

  const symbols = entries.map((e) => e.symbol);
  const matrix = entries.map((e) => commonDates.map((d) => e.map.get(d) ?? 0));
  return { dates: commonDates, symbols, matrix };
}

/**
 * Sample covariance matrix for a return matrix (rows = symbols, cols = observations).
 * Returns daily covariance matching the units of the input returns.
 */
export function covarianceMatrix(returnMatrix: number[][]): number[][] {
  const m = returnMatrix.length;
  if (m === 0) return [];
  let n = Infinity;
  for (const row of returnMatrix) n = Math.min(n, row.length);
  if (!Number.isFinite(n) || n < 2) {
    return Array.from({ length: m }, () => Array.from({ length: m }, () => 0));
  }

  const means = returnMatrix.map((row) => mean(row.slice(0, n)));
  const cov: number[][] = Array.from({ length: m }, () => Array.from({ length: m }, () => 0));
  const denom = n - 1;

  for (let i = 0; i < m; i++) {
    const rowI = returnMatrix[i]!;
    const muI = means[i] ?? 0;
    for (let j = i; j < m; j++) {
      const rowJ = returnMatrix[j]!;
      const muJ = means[j] ?? 0;
      let sum = 0;
      for (let t = 0; t < n; t++) {
        sum += ((rowI[t] ?? 0) - muI) * ((rowJ[t] ?? 0) - muJ);
      }
      const val = sum / denom;
      cov[i]![j] = val;
      cov[j]![i] = val;
    }
  }
  return cov;
}

/**
 * Lower-triangular Cholesky decomposition L such that L * L^T ≈ mat.
 * Adds tiny diagonal jitter when the matrix is near-singular or slightly indefinite.
 */
export function cholesky(mat: number[][]): number[][] {
  const n = mat.length;
  if (n === 0) return [];

  let maxDiag = 1;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(mat[i]?.[i] ?? 0);
    if (d > maxDiag) maxDiag = d;
  }

  const attempt = (jitter: number, clampPivots: boolean): number[][] | null => {
    const l: number[][] = Array.from({ length: n }, () => Array.from({ length: n }, () => 0));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j <= i; j++) {
        const aij = 0.5 * ((mat[i]?.[j] ?? 0) + (mat[j]?.[i] ?? 0)) + (i === j ? jitter : 0);
        let sum = 0;
        for (let k = 0; k < j; k++) {
          sum += (l[i]![k] ?? 0) * (l[j]![k] ?? 0);
        }
        if (i === j) {
          const pivot = aij - sum;
          if (pivot <= 0) {
            if (!clampPivots) return null;
            l[i]![j] = Math.sqrt(1e-12);
          } else {
            l[i]![j] = Math.sqrt(pivot);
          }
        } else {
          const diag = l[j]![j] ?? 0;
          l[i]![j] = diag > 0 ? (aij - sum) / diag : 0;
        }
      }
    }
    return l;
  };

  const jitters = [0, 1e-10, 1e-8, 1e-6, 1e-4, 1e-2];
  for (const j of jitters) {
    const res = attempt(j * maxDiag, false);
    if (res) return res;
  }
  return attempt(1e-2 * maxDiag, true) ?? [];
}

/**
 * Historical simulation VaR and CVaR (Expected Shortfall) in percent, positive numbers represent loss.
 * Scales 1-day statistics by sqrt(horizonDays).
 */
export function historicalVarCvar(
  portfolioReturns: number[],
  confidence: number,
  horizonDays = 1,
): VarCvar {
  if (portfolioReturns.length === 0) return { varPct: 0, cvarPct: 0 };
  const c = normalizeConfidence(confidence);
  const scale = Math.sqrt(Math.max(1, horizonDays));
  const sorted = [...portfolioReturns].filter((r) => Number.isFinite(r)).sort((a, b) => a - b);
  if (sorted.length === 0) return { varPct: 0, cvarPct: 0 };

  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((1 - c) * sorted.length)));
  const q = sorted[idx] ?? 0;
  const tail = sorted.slice(0, idx + 1);
  const tailMean = mean(tail);

  const var1d = Math.max(0, -q);
  const cvar1d = Math.max(var1d, -tailMean);
  return {
    varPct: var1d * scale * 100,
    cvarPct: cvar1d * scale * 100,
  };
}

/**
 * Parametric (variance-covariance Normal) VaR and CVaR in percent.
 */
export function parametricVarCvar(
  annualVolPct: number,
  confidence: number,
  horizonDays = 1,
): VarCvar {
  const vol = Math.max(0, Number.isFinite(annualVolPct) ? annualVolPct : 0);
  if (vol === 0) return { varPct: 0, cvarPct: 0 };
  const c = normalizeConfidence(confidence);
  const dailyVol = vol / 100 / Math.sqrt(TRADING_DAYS);
  const horizonVol = dailyVol * Math.sqrt(Math.max(1, horizonDays));
  const z = normInv(c);
  const esFactor = normPdf(z) / (1 - c);
  return {
    varPct: horizonVol * z * 100,
    cvarPct: horizonVol * esFactor * 100,
  };
}

/**
 * Deterministic Monte Carlo VaR and CVaR using Mulberry32 + Box-Muller normals and Cholesky factor.
 * `cov` must be a daily covariance matrix aligned with `weights`.
 */
export function monteCarloVarCvar(
  weights: number[],
  cov: number[][],
  confidence: number,
  draws = 5000,
  seed = 42,
): VarCvar {
  const m = weights.length;
  const count = Math.max(0, Math.floor(draws));
  if (m === 0 || cov.length !== m || count === 0) return { varPct: 0, cvarPct: 0 };

  const l = cholesky(cov);
  if (l.length !== m) return { varPct: 0, cvarPct: 0 };

  // Precompute a = L^T * w so each draw w^T (L z) = a^T z.
  const a: number[] = Array.from({ length: m }, () => 0);
  for (let k = 0; k < m; k++) {
    let sum = 0;
    for (let i = k; i < m; i++) {
      sum += (l[i]?.[k] ?? 0) * (weights[i] ?? 0);
    }
    a[k] = sum;
  }

  const rand = mulberry32(seed);
  const nextNormal = (): number => {
    const u1 = Math.max(1e-12, rand());
    const u2 = rand();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  const simReturns: number[] = new Array<number>(count);
  for (let d = 0; d < count; d++) {
    let r = 0;
    for (let k = 0; k < m; k++) {
      r += (a[k] ?? 0) * nextNormal();
    }
    simReturns[d] = r;
  }

  return historicalVarCvar(simReturns, confidence, 1);
}

/** Herfindahl-Hirschman concentration index on a 0..10000 scale using absolute weights. */
export function herfindahlIndex(weights: readonly number[]): number {
  let sumAbs = 0;
  for (const w of weights) sumAbs += Math.abs(w);
  if (sumAbs <= 0) return 0;
  let sumSq = 0;
  for (const w of weights) {
    const norm = Math.abs(w) / sumAbs;
    sumSq += norm * norm;
  }
  return sumSq * 10000;
}

function computeMaxDrawdownPct(returns: readonly number[]): number {
  if (returns.length === 0) return 0;
  let equity = 1;
  let peak = 1;
  let maxDd = 0;
  for (const r of returns) {
    equity *= 1 + r;
    if (equity > peak) peak = equity;
    const dd = peak > 0 ? (peak - equity) / peak : 0;
    if (dd > maxDd) maxDd = dd;
  }
  return maxDd * 100;
}

/**
 * Computes full portfolio risk summary including VaR/CVaR (Historical, Parametric, MC)
 * for 1-day and 10-day horizons, Sharpe, Sortino, max drawdown, and per-position MCTR/Component VaR.
 */
export function computePortfolioRisk(
  positions: RiskPositionInput[],
  returnSeries: Record<string, DailyClosePoint[]>,
  confidence: number,
  navGbp: number,
): RiskSummary {
  const conf = confidence > 1 ? confidence : confidence * 100;
  const confNorm = normalizeConfidence(confidence);
  const z = normInv(confNorm);

  let grossExposureGbp = 0;
  let netExposureGbp = 0;
  for (const p of positions) {
    grossExposureGbp += Math.abs(p.marketValueGbp);
    netExposureGbp += p.marketValueGbp;
  }
  const effectiveNav = navGbp > 0 ? navGbp : grossExposureGbp;
  const grossExposurePct = effectiveNav > 0 ? (grossExposureGbp / effectiveNav) * 100 : 0;
  const netExposurePct = effectiveNav > 0 ? (netExposureGbp / effectiveNav) * 100 : 0;

  const weightList = positions.map((p) => (effectiveNav > 0 ? p.marketValueGbp / effectiveNav : 0));
  const maxWeightPct = weightList.reduce((acc, w) => Math.max(acc, Math.abs(w) * 100), 0);
  const hhi = herfindahlIndex(weightList);

  // Aggregate market value per symbol for covariance math.
  const mvBySymbol = new Map<string, number>();
  const seriesForPortfolio: Record<string, DailyClosePoint[]> = {};
  for (const p of positions) {
    const sym = p.symbol.toUpperCase();
    mvBySymbol.set(sym, (mvBySymbol.get(sym) ?? 0) + p.marketValueGbp);
    const s = returnSeries[p.symbol] ?? returnSeries[sym];
    if (s && s.length >= 2) seriesForPortfolio[sym] = s;
  }

  const aligned = alignReturns(seriesForPortfolio);
  const nObs = aligned.dates.length;
  const cov = covarianceMatrix(aligned.matrix);
  const alignedWeights = aligned.symbols.map((sym) =>
    effectiveNav > 0 ? (mvBySymbol.get(sym) ?? 0) / effectiveNav : 0,
  );

  // Portfolio daily return series on aligned dates.
  const portReturns: number[] = [];
  for (let t = 0; t < nObs; t++) {
    let r = 0;
    for (let i = 0; i < aligned.symbols.length; i++) {
      r += (alignedWeights[i] ?? 0) * (aligned.matrix[i]?.[t] ?? 0);
    }
    portReturns.push(r);
  }

  // Sigma * w vector for variance, MCTR, and component VaR.
  const sigmaW: number[] = aligned.symbols.map((_, i) => {
    let s = 0;
    for (let j = 0; j < aligned.symbols.length; j++) {
      s += (cov[i]?.[j] ?? 0) * (alignedWeights[j] ?? 0);
    }
    return s;
  });

  let dailyVar = 0;
  for (let i = 0; i < aligned.symbols.length; i++) {
    dailyVar += (alignedWeights[i] ?? 0) * (sigmaW[i] ?? 0);
  }
  const dailyVol = Math.sqrt(Math.max(0, dailyVar));
  const annualVolPct = dailyVol * Math.sqrt(TRADING_DAYS) * 100;

  const meanDaily = mean(portReturns);
  const annualReturnPct = meanDaily * TRADING_DAYS * 100;
  const dailyRf = DEFAULT_RISK_FREE_RATE / TRADING_DAYS;

  let sharpe: number | null = null;
  let sortino: number | null = null;
  if (nObs >= 2 && dailyVol > 0) {
    sharpe = ((meanDaily - dailyRf) * TRADING_DAYS) / (dailyVol * Math.sqrt(TRADING_DAYS));
    let downsideSq = 0;
    for (const r of portReturns) {
      const diff = Math.min(0, r - dailyRf);
      downsideSq += diff * diff;
    }
    const downsideDaily = Math.sqrt(downsideSq / nObs);
    if (downsideDaily > 0) {
      sortino = ((meanDaily - dailyRf) * TRADING_DAYS) / (downsideDaily * Math.sqrt(TRADING_DAYS));
    }
  }

  const maxDrawdownPct = computeMaxDrawdownPct(portReturns);
  const historical1d = historicalVarCvar(portReturns, conf, 1);
  const historical10d = historicalVarCvar(portReturns, conf, 10);
  const parametric1d = parametricVarCvar(annualVolPct, conf, 1);
  const parametric10d = parametricVarCvar(annualVolPct, conf, 10);
  const monteCarlo1d = monteCarloVarCvar(alignedWeights, cov, conf, 5000, 42);
  const sqrt10 = Math.sqrt(10);
  const monteCarlo10d: VarCvar = {
    varPct: monteCarlo1d.varPct * sqrt10,
    cvarPct: monteCarlo1d.cvarPct * sqrt10,
  };

  const paramVar1dGbp = (parametric1d.varPct / 100) * effectiveNav;
  const idxBySymbol = new Map<string, number>();
  aligned.symbols.forEach((sym, i) => idxBySymbol.set(sym, i));

  const positionRows: PositionRiskRow[] = positions.map((p) => {
    const sym = p.symbol.toUpperCase();
    const w = effectiveNav > 0 ? p.marketValueGbp / effectiveNav : 0;
    const idx = idxBySymbol.get(sym);

    if (idx === undefined || nObs < 2) {
      // Fall back to standalone volatility if symbol was not in aligned set.
      const ownSeries = returnSeries[p.symbol] ?? returnSeries[sym];
      let standaloneVol: number | null = null;
      let ownObs = 0;
      if (ownSeries && ownSeries.length >= 3) {
        const ownAligned = alignReturns({ [sym]: ownSeries });
        const ownCov = covarianceMatrix(ownAligned.matrix);
        ownObs = ownAligned.dates.length;
        if (ownObs >= 2) {
          standaloneVol = Math.sqrt(Math.max(0, ownCov[0]?.[0] ?? 0)) * Math.sqrt(TRADING_DAYS) * 100;
        }
      }
      return {
        symbol: sym,
        name: p.name ?? sym,
        currency: p.currency,
        quantity: p.quantity,
        marketValueGbp: p.marketValueGbp,
        weightPct: w * 100,
        annualVolPct: standaloneVol,
        mctrPct: null,
        componentVarGbp: null,
        componentVarPct: null,
        observations: ownObs,
      };
    }

    const posDailyVar = cov[idx]?.[idx] ?? 0;
    const posAnnualVolPct = Math.sqrt(Math.max(0, posDailyVar)) * Math.sqrt(TRADING_DAYS) * 100;
    const mctrDaily = dailyVol > 0 ? (sigmaW[idx] ?? 0) / dailyVol : 0;
    const mctrPct = mctrDaily * Math.sqrt(TRADING_DAYS) * 100;
    const componentVarGbp = w * mctrDaily * z * effectiveNav;
    const componentVarPct = paramVar1dGbp > 0 ? (componentVarGbp / paramVar1dGbp) * 100 : 0;

    return {
      symbol: sym,
      name: p.name ?? sym,
      currency: p.currency,
      quantity: p.quantity,
      marketValueGbp: p.marketValueGbp,
      weightPct: w * 100,
      annualVolPct: posAnnualVolPct,
      mctrPct,
      componentVarGbp,
      componentVarPct,
      observations: nObs,
    };
  });

  positionRows.sort((a, b) => Math.abs(b.componentVarGbp ?? 0) - Math.abs(a.componentVarGbp ?? 0));

  return {
    confidence: conf,
    observations: nObs,
    navGbp: effectiveNav,
    grossExposureGbp,
    grossExposurePct,
    netExposureGbp,
    netExposurePct,
    annualVolPct,
    annualReturnPct,
    sharpe,
    sortino,
    maxDrawdownPct,
    maxWeightPct,
    hhi,
    historical1d,
    historical10d,
    parametric1d,
    parametric10d,
    monteCarlo1d,
    monteCarlo10d,
    positions: positionRows,
  };
}

function isTechPosition(p: RiskPositionInput): boolean {
  const hasLiveSector = Boolean(p.sector && p.sector.trim().length > 0);
  if (hasLiveSector) {
    if (/tech|semiconductor|software|information/i.test(p.sector!)) return true;
    if (p.industry && /tech|semiconductor|software/i.test(p.industry)) return true;
    return false;
  }
  if (TECH_SYMBOLS.has(p.symbol.toUpperCase())) return true;
  if (p.name && /\b(semiconductor|software|cloud|micro|tech|technologies|ai)\b/i.test(p.name)) return true;
  return false;
}

function isBondPosition(p: RiskPositionInput): boolean {
  return Boolean(p.assetClass && /bond|fixed|gilt|treasury|credit|debt/i.test(p.assetClass));
}

/** Evaluates a stress scenario across portfolio positions, returning GBP and NAV% impacts. */
export function evaluateStress(positions: RiskPositionInput[], scenario: StressScenario): StressResult {
  const gross = positions.reduce((acc, p) => acc + Math.abs(p.marketValueGbp), 0);
  const net = positions.reduce((acc, p) => acc + p.marketValueGbp, 0);
  const navGbp = net > 0 ? net : gross > 0 ? gross : 0;

  let totalImpactGbp = 0;
  const results: StressPositionResult[] = positions.map((p) => {
    const mv = p.marketValueGbp;
    const isBond = isBondPosition(p);
    const eqShock =
      isBond
        ? 0
        : scenario.techShockPct !== undefined && isTechPosition(p)
          ? scenario.techShockPct
          : scenario.equityShockPct;
    const eqFrac = eqShock / 100;
    const fxFrac = p.currency.toUpperCase() === "USD" ? scenario.fxUsdGbpShockPct / 100 : 0;

    let ratesFrac = 0;
    if (isBond) {
      const duration = p.durationYears ?? 5;
      ratesFrac = -duration * (scenario.ratesShockBps / 10000);
    } else if (p.durationYears !== undefined) {
      ratesFrac = -p.durationYears * (scenario.ratesShockBps / 10000);
    }

    const equityImpactGbp = mv * eqFrac;
    const ratesImpactGbp = mv * ratesFrac;
    const fxImpactGbp = (mv + equityImpactGbp + ratesImpactGbp) * fxFrac;
    const total = equityImpactGbp + ratesImpactGbp + fxImpactGbp;
    totalImpactGbp += total;

    return {
      symbol: p.symbol.toUpperCase(),
      name: p.name ?? p.symbol.toUpperCase(),
      currency: p.currency,
      marketValueGbp: mv,
      equityImpactGbp,
      fxImpactGbp,
      ratesImpactGbp,
      totalImpactGbp: total,
      impactPctOfPosition: mv !== 0 ? (total / Math.abs(mv)) * 100 : 0,
      impactPctOfNav: navGbp > 0 ? (total / navGbp) * 100 : 0,
    };
  });

  results.sort((a, b) => a.totalImpactGbp - b.totalImpactGbp);
  const worstPosition = results[0] ?? null;
  const bestPosition = results[results.length - 1] ?? null;

  return {
    scenario,
    navGbp,
    totalImpactGbp,
    totalImpactPct: navGbp > 0 ? (totalImpactGbp / navGbp) * 100 : 0,
    worstPosition,
    bestPosition,
    positions: results,
  };
}

function liquidityTierOf(daysAt10: number | null): LiquidityTier {
  if (daysAt10 === null || !Number.isFinite(daysAt10)) return "No data";
  if (daysAt10 <= 1) return "Liquid";
  if (daysAt10 <= 5) return "Watch";
  return "Illiquid";
}

/**
 * Computes position liquidity metrics and days to liquidate at 10% and 20% of 20-day ADV.
 */
export function computeLiquidity(
  positions: RiskPositionInput[],
  adv20BySymbol: Record<string, number>,
  navGbp: number,
): LiquidityRow[] {
  const gross = positions.reduce((acc, p) => acc + Math.abs(p.marketValueGbp), 0);
  const effectiveNav = navGbp > 0 ? navGbp : gross;

  const rows: LiquidityRow[] = positions.map((p) => {
    const sym = p.symbol.toUpperCase();
    const adv = adv20BySymbol[p.symbol] ?? adv20BySymbol[sym] ?? null;
    const validAdv = adv !== null && Number.isFinite(adv) && adv > 0 ? adv : null;
    const absQty = Math.abs(p.quantity);
    const absMv = Math.abs(p.marketValueGbp);
    const impliedGbpPerShare = absQty > 0 ? absMv / absQty : null;

    const adv20ValueGbp =
      validAdv !== null && impliedGbpPerShare !== null ? validAdv * impliedGbpPerShare : null;
    const pctOfAdv = validAdv !== null ? (absQty / validAdv) * 100 : null;
    const daysAt10PctAdv = validAdv !== null ? absQty / (validAdv * 0.1) : null;
    const daysAt20PctAdv = validAdv !== null ? absQty / (validAdv * 0.2) : null;

    return {
      symbol: sym,
      name: p.name ?? sym,
      exchange: p.exchange ?? "",
      currency: p.currency,
      quantity: p.quantity,
      marketValueGbp: p.marketValueGbp,
      weightPct: effectiveNav > 0 ? (p.marketValueGbp / effectiveNav) * 100 : 0,
      adv20Shares: validAdv,
      adv20ValueGbp,
      pctOfAdv,
      daysAt10PctAdv,
      daysAt20PctAdv,
      tier: liquidityTierOf(daysAt10PctAdv),
    };
  });

  rows.sort((a, b) => (b.daysAt10PctAdv ?? -1) - (a.daysAt10PctAdv ?? -1));
  return rows;
}

const METRIC_LABELS: Record<RiskLimitMetric, string> = {
  max_weight_pct: "Max position weight %",
  var_95_pct: "1D VaR 95% %",
  max_drawdown_pct: "Max drawdown %",
  gross_exposure_pct: "Gross exposure %",
  days_to_liquidate: "Days to liquidate (10% ADV)",
};

/** Evaluates active risk limits against current portfolio metrics and returns breaches/warnings. */
export function evaluateLimits(limits: RiskLimit[], metrics: LimitMetrics): LimitBreach[] {
  const breaches: LimitBreach[] = [];
  for (const limit of limits) {
    if (!limit.active) continue;
    const actual = metrics[limit.metric];
    if (actual === null || actual === undefined || !Number.isFinite(actual)) continue;
    if (actual > limit.threshold) {
      const excess = actual - limit.threshold;
      const unit = limit.metric === "days_to_liquidate" ? "d" : "%";
      breaches.push({
        limitId: limit.limitId,
        name: limit.name,
        metric: limit.metric,
        threshold: limit.threshold,
        actual,
        severity: limit.severity,
        excess,
        message: `${METRIC_LABELS[limit.metric]} is ${actual.toFixed(2)}${unit} (limit ${limit.threshold.toFixed(2)}${unit}, +${excess.toFixed(2)}${unit}).`,
      });
    }
  }
  breaches.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "breach" ? -1 : 1;
    return b.excess - a.excess;
  });
  return breaches;
}
