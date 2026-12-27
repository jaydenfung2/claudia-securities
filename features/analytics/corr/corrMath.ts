import { correlationMatrix, jacobiEigen, mean, stdDev } from "@shared/math/linalg";

export interface DailyPoint {
  date: string;
  close: number;
}

export interface AlignedReturns {
  symbols: string[];
  dates: string[];
  /** returns[i][t] is asset i's log return on dates[t]. */
  returns: number[][];
}

export interface CorrelationBreakRow {
  assetA: string;
  assetB: string;
  corr30d: number;
  corr252d: number;
  delta: number;
  absDelta: number;
  isSpike: boolean;
  direction: "converging" | "diverging" | "stable";
}

export interface PcaLoadingRow {
  symbol: string;
  pc1: number;
  pc2: number;
  pc3: number;
  dominantPc: "PC1" | "PC2" | "PC3";
}

export interface PcaComponentRow {
  index: number;
  label: string;
  eigenvalue: number;
  variancePct: number;
  cumulativePct: number;
  weight: number;
  entropy: number;
}

export interface PcaResult {
  symbols: string[];
  eigenvalues: number[];
  varianceExplainedPct: number[];
  cumulativePct: number[];
  components: PcaComponentRow[];
  loadings: PcaLoadingRow[];
  /** Effective Number of Independent Bets: exp(-sum(p_i * ln(p_i))). */
  nEff: number;
  trace: number;
}

const clampCorr = (r: number): number => {
  if (!Number.isFinite(r)) return 0;
  return Math.max(-1, Math.min(1, r));
};

/** Correlation distance metric: d = sqrt(2 * (1 - r)), in [0, 2]. */
export function correlationDistance(r: number): number {
  return Math.sqrt(Math.max(0, 2 * (1 - clampCorr(r))));
}

/**
 * Aligns daily close series across symbols on common dates and returns daily log returns.
 * Symbols with fewer than `minPoints` valid closes are excluded before date intersection.
 */
export function alignReturnSeries(
  seriesBySymbol: Record<string, readonly DailyPoint[]>,
  maxReturnObs?: number,
  minPoints = 10,
): AlignedReturns {
  const entries = Object.entries(seriesBySymbol)
    .map(([sym, pts]) => {
      const map = new Map<string, number>();
      for (const p of pts) {
        if (Number.isFinite(p.close) && p.close > 0) map.set(p.date, p.close);
      }
      return { symbol: sym, map };
    })
    .filter((e) => e.map.size >= minPoints);

  if (entries.length === 0) return { symbols: [], dates: [], returns: [] };

  // Start with the shortest date set to keep intersection fast.
  entries.sort((a, b) => a.map.size - b.map.size);
  let commonDates = [...entries[0]!.map.keys()].filter((d) =>
    entries.every((e) => e.map.has(d)),
  );
  commonDates.sort();

  // Preserve original alphabetical ordering for determinism.
  entries.sort((a, b) => a.symbol.localeCompare(b.symbol));
  const symbols = entries.map((e) => e.symbol);

  if (maxReturnObs !== undefined && maxReturnObs > 0 && commonDates.length > maxReturnObs + 1) {
    commonDates = commonDates.slice(-(maxReturnObs + 1));
  }

  if (commonDates.length < 2) {
    return { symbols, dates: [], returns: symbols.map(() => []) };
  }

  const dates = commonDates.slice(1);
  const returns = entries.map((e) => {
    const out: number[] = [];
    for (let t = 1; t < commonDates.length; t++) {
      const prev = e.map.get(commonDates[t - 1]!)!;
      const cur = e.map.get(commonDates[t]!)!;
      out.push(Math.log(cur / prev));
    }
    return out;
  });

  return { symbols, dates, returns };
}

/**
 * Agglomerative single-linkage hierarchical clustering over correlation distance
 * d = sqrt(2 * (1 - r)). Returns a leaf index permutation so correlated asset
 * blocks sit adjacent on the heatmap.
 */
export function singleLinkageClusterOrder(corr: readonly (readonly number[])[]): number[] {
  const n = corr.length;
  if (n <= 1) return n === 1 ? [0] : [];

  const dist: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 0 : correlationDistance(corr[i]?.[j] ?? 0))),
  );

  // Maintain active clusters and their minimum pairwise distances (O(N^2) total).
  const clusters: number[][] = Array.from({ length: n }, (_, i) => [i]);
  const cDist: number[][] = dist.map((row) => row.slice());

  while (clusters.length > 1) {
    let bestA = 0;
    let bestB = 1;
    let bestDist = Infinity;

    const m = clusters.length;
    for (let a = 0; a < m; a++) {
      const rowA = cDist[a]!;
      for (let b = a + 1; b < m; b++) {
        const minD = rowA[b]!;
        if (minD < bestDist) {
          bestDist = minD;
          bestA = a;
          bestB = b;
        }
      }
    }

    clusters[bestA]!.push(...clusters[bestB]!);
    const rowA = cDist[bestA]!;
    const rowB = cDist[bestB]!;
    for (let c = 0; c < m; c++) {
      if (c === bestA || c === bestB) continue;
      const updated = Math.min(rowA[c]!, rowB[c]!);
      rowA[c] = updated;
      cDist[c]![bestA] = updated;
    }

    clusters.splice(bestB, 1);
    cDist.splice(bestB, 1);
    for (let c = 0; c < cDist.length; c++) {
      cDist[c]!.splice(bestB, 1);
    }
  }

  return clusters[0]!;
}

/** Reorders rows and columns of a square matrix according to `order`. */
export function reorderMatrix(
  matrix: readonly (readonly number[])[],
  order: readonly number[],
): number[][] {
  return order.map((i) => order.map((j) => matrix[i]?.[j] ?? 0));
}

/** Computes mean of strictly upper-triangle pairwise correlations. */
export function averagePairwiseCorrelation(corr: readonly (readonly number[])[]): number {
  const n = corr.length;
  if (n < 2) return 0;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      sum += clampCorr(corr[i]?.[j] ?? 0);
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

/** Computes min and max off-diagonal correlation values. */
export function correlationExtremes(corr: readonly (readonly number[])[]): {
  min: number | null;
  max: number | null;
  minPair: [number, number] | null;
  maxPair: [number, number] | null;
} {
  const n = corr.length;
  if (n < 2) return { min: null, max: null, minPair: null, maxPair: null };
  let min = Infinity;
  let max = -Infinity;
  let minPair: [number, number] | null = null;
  let maxPair: [number, number] | null = null;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const r = clampCorr(corr[i]?.[j] ?? 0);
      if (r < min) {
        min = r;
        minPair = [i, j];
      }
      if (r > max) {
        max = r;
        maxPair = [i, j];
      }
    }
  }
  return { min, max, minPair, maxPair };
}

/**
 * Rolling short-window vs long-window correlation spike / diversification breakdown detector.
 * Flags pairs with |Δr| >= threshold (default 0.30) and sorts by largest |Δr| descending.
 */
export function detectCorrelationBreaks(
  symbols: readonly string[],
  returnsByAsset: readonly (readonly number[])[],
  shortWindow = 30,
  longWindow = 252,
  threshold = 0.3,
): { rows: CorrelationBreakRow[]; shortCorr: number[][]; longCorr: number[][] } {
  const k = symbols.length;
  if (k < 2 || returnsByAsset.length < k) {
    return { rows: [], shortCorr: [], longCorr: [] };
  }
  const obs = returnsByAsset[0]?.length ?? 0;
  if (obs < Math.min(5, shortWindow)) {
    return { rows: [], shortCorr: [], longCorr: [] };
  }

  const sWin = Math.min(shortWindow, obs);
  const lWin = Math.min(longWindow, obs);

  const shortSeries = returnsByAsset.map((arr) => arr.slice(-sWin));
  const longSeries = returnsByAsset.map((arr) => arr.slice(-lWin));

  const shortCorr = correlationMatrix(shortSeries);
  const longCorr = correlationMatrix(longSeries);

  const rows: CorrelationBreakRow[] = [];
  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      const cShort = clampCorr(shortCorr[i]![j]!);
      const cLong = clampCorr(longCorr[i]![j]!);
      const delta = cShort - cLong;
      const absDelta = Math.abs(delta);
      const isSpike = absDelta >= threshold;
      const direction: CorrelationBreakRow["direction"] = !isSpike
        ? "stable"
        : delta > 0
          ? "converging"
          : "diverging";
      rows.push({
        assetA: symbols[i]!,
        assetB: symbols[j]!,
        corr30d: cShort,
        corr252d: cLong,
        delta,
        absDelta,
        isSpike,
        direction,
      });
    }
  }

  rows.sort((a, b) => b.absDelta - a.absDelta || a.assetA.localeCompare(b.assetA));
  return { rows, shortCorr, longCorr };
}

/** Computes rolling average pairwise correlation across aligned dates in O(N * K^2). */
export function rollingAvgPairwiseCorrelation(
  dates: readonly string[],
  returnsByAsset: readonly (readonly number[])[],
  window = 30,
): { date: string; avgCorr: number }[] {
  const k = returnsByAsset.length;
  const n = dates.length;
  if (k < 2 || n < window || window < 3) return [];

  const sum = new Float64Array(k);
  const sumSq = new Float64Array(k);
  const sumProd = new Float64Array(k * k);
  const pairCount = (k * (k - 1)) / 2;
  const invW = 1 / window;

  const updateWindow = (t: number, sign: 1 | -1) => {
    for (let i = 0; i < k; i++) {
      const xi = returnsByAsset[i]?.[t] ?? 0;
      sum[i]! += sign * xi;
      sumSq[i]! += sign * xi * xi;
      const base = i * k;
      for (let j = i + 1; j < k; j++) {
        const xj = returnsByAsset[j]?.[t] ?? 0;
        sumProd[base + j]! += sign * xi * xj;
      }
    }
  };

  for (let t = 0; t < window; t++) updateWindow(t, 1);

  const computeAvg = (): number => {
    let total = 0;
    for (let i = 0; i < k; i++) {
      const si = sum[i]!;
      const varI = Math.max(0, sumSq[i]! - si * si * invW);
      const base = i * k;
      for (let j = i + 1; j < k; j++) {
        const sj = sum[j]!;
        const varJ = Math.max(0, sumSq[j]! - sj * sj * invW);
        const denom = Math.sqrt(varI * varJ);
        const r = denom < 1e-18 ? 0 : clampCorr((sumProd[base + j]! - si * sj * invW) / denom);
        total += r;
      }
    }
    return total / pairCount;
  };

  const out: { date: string; avgCorr: number }[] = [{ date: dates[window - 1]!, avgCorr: computeAvg() }];
  for (let end = window + 1; end <= n; end++) {
    updateWindow(end - 1, 1);
    updateWindow(end - 1 - window, -1);
    out.push({ date: dates[end - 1]!, avgCorr: computeAvg() });
  }
  return out;
}

/**
 * Computes annualised return & volatility summary stats for each asset using
 * `mean` and `stdDev` from @shared/math/linalg.
 */
export function assetReturnStats(
  symbols: readonly string[],
  returnsByAsset: readonly (readonly number[])[],
): Array<{ symbol: string; annReturn: number; annVol: number }> {
  return symbols.map((symbol, i) => {
    const r = returnsByAsset[i] ?? [];
    return {
      symbol,
      annReturn: mean(r) * 252,
      annVol: stdDev(r, 1) * Math.sqrt(252),
    };
  });
}

/**
 * PCA over a correlation matrix via cyclic Jacobi eigendecomposition.
 * Computes eigenvalue variance %, cumulative %, top 3 PC loadings per asset,
 * and Effective Number of Independent Bets N_eff = exp(-sum(p_i * ln(p_i))).
 */
export function computePca(
  symbols: readonly string[],
  corrMatrix: readonly (readonly number[])[],
): PcaResult {
  const n = symbols.length;
  if (n === 0 || corrMatrix.length !== n) {
    return {
      symbols: [...symbols],
      eigenvalues: [],
      varianceExplainedPct: [],
      cumulativePct: [],
      components: [],
      loadings: [],
      nEff: 0,
      trace: 0,
    };
  }

  const { values, vectors } = jacobiEigen(corrMatrix);
  const clamped = values.map((v) => Math.max(0, v));
  const posSum = clamped.reduce((s, v) => s + v, 0);
  const trace = values.reduce((s, v) => s + v, 0);

  let cumulative = 0;
  let entropySum = 0;
  const varianceExplainedPct: number[] = [];
  const cumulativePct: number[] = [];
  const components: PcaComponentRow[] = [];

  for (let i = 0; i < n; i++) {
    const ev = values[i] ?? 0;
    const p = posSum > 0 ? clamped[i]! / posSum : 0;
    const varPct = p * 100;
    cumulative += varPct;
    const ent = p > 1e-15 ? -p * Math.log(p) : 0;
    entropySum += ent;

    varianceExplainedPct.push(varPct);
    cumulativePct.push(cumulative);
    components.push({
      index: i + 1,
      label: `PC${i + 1}`,
      eigenvalue: ev,
      variancePct: varPct,
      cumulativePct: cumulative,
      weight: p,
      entropy: ent,
    });
  }

  const nEff = posSum > 0 ? Math.exp(entropySum) : 0;

  const loadings: PcaLoadingRow[] = symbols.map((symbol, row) => {
    const pc1 = vectors[row]?.[0] ?? 0;
    const pc2 = n > 1 ? (vectors[row]?.[1] ?? 0) : 0;
    const pc3 = n > 2 ? (vectors[row]?.[2] ?? 0) : 0;
    const a1 = Math.abs(pc1);
    const a2 = Math.abs(pc2);
    const a3 = Math.abs(pc3);
    const dominantPc: PcaLoadingRow["dominantPc"] =
      a1 >= a2 && a1 >= a3 ? "PC1" : a2 >= a3 ? "PC2" : "PC3";
    return { symbol, pc1, pc2, pc3, dominantPc };
  });

  return {
    symbols: [...symbols],
    eigenvalues: values,
    varianceExplainedPct,
    cumulativePct,
    components,
    loadings,
    nEff,
    trace,
  };
}

/** Parses Yahoo Finance v8 chart JSON into sorted daily closing points. */
export function parseYahooChart(raw: unknown): DailyPoint[] {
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
    .sort((x, y) => x[0].localeCompare(y[0]))
    .map(([date, close]) => ({ date, close }));
}
