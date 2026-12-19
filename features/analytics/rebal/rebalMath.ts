import type {
  BlackLittermanView,
  DriftRow,
  FrontierPoint,
  HoldingInput,
  LotMethod,
  TaxLot,
  TaxLotResult,
  TradeInput,
  WashSaleFlag,
} from "./types";

const EPS = 1e-12;
const DAY_MS = 86_400_000;

function dot(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] ?? 0) * (b[i] ?? 0);
  return sum;
}

function matVec(A: readonly (readonly number[])[], x: readonly number[]): number[] {
  return A.map((row) => dot(row, x));
}

function matMul(A: readonly (readonly number[])[], B: readonly (readonly number[])[]): number[][] {
  const rows = A.length;
  const cols = B[0]?.length ?? 0;
  const inner = B.length;
  const out: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = 0; i < rows; i++) {
    const aRow = A[i]!;
    const outRow = out[i]!;
    for (let k = 0; k < inner; k++) {
      const aik = aRow[k] ?? 0;
      const bRow = B[k]!;
      for (let j = 0; j < cols; j++) {
        outRow[j] = (outRow[j] ?? 0) + aik * (bRow[j] ?? 0);
      }
    }
  }
  return out;
}

function transpose(A: readonly (readonly number[])[]): number[][] {
  const rows = A.length;
  const cols = A[0]?.length ?? 0;
  const out: number[][] = Array.from({ length: cols }, () => new Array<number>(rows).fill(0));
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      out[j]![i] = A[i]![j] ?? 0;
    }
  }
  return out;
}

/** Gaussian elimination with partial pivoting for A * X = B (returns X). */
function solveMatrix(A: readonly (readonly number[])[], B: readonly (readonly number[])[]): number[][] {
  const n = A.length;
  const m = B[0]?.length ?? 0;
  const M: number[][] = A.map((row, i) => [...row, ...B[i]!]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(M[col]![col] ?? 0);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(M[r]![col] ?? 0);
      if (val > pivotAbs) {
        pivotAbs = val;
        pivotRow = r;
      }
    }
    if (pivotAbs < EPS) {
      // Tiny ridge fallback for near-singular matrices.
      M[col]![col] = (M[col]![col] ?? 0) + 1e-8;
    } else if (pivotRow !== col) {
      const tmp = M[col]!;
      M[col] = M[pivotRow]!;
      M[pivotRow] = tmp;
    }
    const diag = M[col]![col]!;
    for (let j = col; j < n + m; j++) M[col]![j] = M[col]![j]! / diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r]![col]!;
      if (factor === 0) continue;
      for (let j = col; j < n + m; j++) M[r]![j] = M[r]![j]! - factor * M[col]![j]!;
    }
  }

  return M.map((row) => row.slice(n));
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalizePositive(w: readonly number[]): number[] {
  const n = w.length;
  if (n === 0) return [];
  const sum = w.reduce((acc, v) => acc + Math.max(0, v), 0);
  if (sum <= EPS) return new Array<number>(n).fill(1 / n);
  return w.map((v) => Math.max(0, v) / sum);
}

/**
 * Euclidean projection onto the bounded long-only simplex:
 * { w : 0 <= w_i <= cap, sum(w_i) = 1 }.
 */
export function projectSimplex(raw: readonly number[], maxWeight?: number): number[] {
  const n = raw.length;
  if (n === 0) return [];
  if (n === 1) return [1];
  const cap = maxWeight !== undefined && Number.isFinite(maxWeight) ? clamp(maxWeight, 1 / n, 1) : 1;

  // Fast exact projection when uncapped (Duchi et al. 2008).
  if (cap >= 1 - EPS) {
    const sorted = [...raw].sort((a, b) => b - a);
    let cumulative = 0;
    let rho = 0;
    for (let j = 0; j < n; j++) {
      cumulative += sorted[j]!;
      const t = (cumulative - 1) / (j + 1);
      if (sorted[j]! > t) rho = j;
    }
    let sumTop = 0;
    for (let j = 0; j <= rho; j++) sumTop += sorted[j]!;
    const theta = (sumTop - 1) / (rho + 1);
    return raw.map((v) => Math.max(0, v - theta));
  }

  // Bisection on Lagrange multiplier for capped simplex.
  let lo = Math.min(...raw) - cap;
  let hi = Math.max(...raw);
  for (let iter = 0; iter < 64; iter++) {
    const mid = 0.5 * (lo + hi);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += clamp(raw[i]! - mid, 0, cap);
    if (sum > 1) lo = mid;
    else hi = mid;
  }
  const lambda = 0.5 * (lo + hi);
  return raw.map((v) => clamp(v - lambda, 0, cap));
}

export function portfolioReturn(weights: readonly number[], expectedReturns: readonly number[]): number {
  return dot(weights, expectedReturns);
}

export function portfolioVariance(weights: readonly number[], cov: readonly (readonly number[])[]): number {
  return Math.max(0, dot(weights, matVec(cov, weights)));
}

export function portfolioVolatility(weights: readonly number[], cov: readonly (readonly number[])[]): number {
  return Math.sqrt(portfolioVariance(weights, cov));
}

function matrixNormUpperBound(cov: readonly (readonly number[])[]): number {
  let maxRowSum = 0;
  for (const row of cov) {
    let s = 0;
    for (const v of row) s += Math.abs(v);
    if (s > maxRowSum) maxRowSum = s;
  }
  return Math.max(maxRowSum, 1e-6);
}

/**
 * Computes drift between current holdings and target model weights (in %).
 * Positive deltaGbp / suggestedShares means buy; negative means sell.
 */
export function computeDrift(
  holdings: readonly HoldingInput[],
  targetWeightsPct: Record<string, number>,
  totalNavGbp: number,
  pricesGbp: Record<string, number>,
): DriftRow[] {
  const bySymbol = new Map<string, { qty: number; currency: string }>();
  for (const h of holdings) {
    const sym = h.symbol.trim().toUpperCase();
    if (!sym) continue;
    const prev = bySymbol.get(sym);
    bySymbol.set(sym, {
      qty: (prev?.qty ?? 0) + h.quantity,
      currency: h.currency ?? prev?.currency ?? "GBP",
    });
  }

  const targets = new Map<string, number>();
  for (const [k, v] of Object.entries(targetWeightsPct)) {
    const sym = k.trim().toUpperCase();
    if (!sym) continue;
    targets.set(sym, Number.isFinite(v) ? v : 0);
  }

  const symbols = new Set<string>([...bySymbol.keys(), ...targets.keys()]);
  let computedSum = 0;
  for (const sym of symbols) {
    const qty = bySymbol.get(sym)?.qty ?? 0;
    const px = pricesGbp[sym] ?? pricesGbp[sym.toLowerCase()] ?? 0;
    computedSum += qty * (Number.isFinite(px) ? px : 0);
  }

  const nav = totalNavGbp > 0 && Number.isFinite(totalNavGbp) ? totalNavGbp : computedSum;
  const rows: DriftRow[] = [];

  for (const sym of symbols) {
    const entry = bySymbol.get(sym);
    const qty = entry?.qty ?? 0;
    const currency = entry?.currency ?? "GBP";
    const rawPx = pricesGbp[sym] ?? pricesGbp[sym.toLowerCase()] ?? 0;
    const priceGbp = Number.isFinite(rawPx) && rawPx > 0 ? rawPx : 0;
    const marketValueGbp = qty * priceGbp;
    const currentPct = nav > 0 ? (marketValueGbp / nav) * 100 : 0;
    const targetPct = targets.get(sym) ?? 0;
    const driftPct = currentPct - targetPct;
    const deltaGbp = (targetPct / 100) * nav - marketValueGbp;
    const suggestedShares = priceGbp > 0 ? deltaGbp / priceGbp : 0;

    rows.push({
      symbol: sym,
      currency,
      quantity: qty,
      priceGbp,
      marketValueGbp,
      currentPct,
      targetPct,
      driftPct,
      deltaGbp,
      suggestedShares,
    });
  }

  rows.sort((a, b) => Math.abs(b.driftPct) - Math.abs(a.driftPct) || a.symbol.localeCompare(b.symbol));
  return rows;
}

/**
 * Long-only minimum-variance portfolio via projected gradient descent onto the simplex.
 */
export function optimizeMinVariance(cov: number[][], maxWeight?: number): number[] {
  const n = cov.length;
  if (n === 0) return [];
  if (n === 1) return [1];

  const L = matrixNormUpperBound(cov);
  const step = 1 / L;
  let w = projectSimplex(new Array<number>(n).fill(1 / n), maxWeight);

  for (let iter = 0; iter < 2500; iter++) {
    const grad = matVec(cov, w);
    const next = projectSimplex(
      w.map((wi, i) => wi - step * grad[i]!),
      maxWeight,
    );
    let maxDiff = 0;
    for (let i = 0; i < n; i++) {
      const diff = Math.abs(next[i]! - w[i]!);
      if (diff > maxDiff) maxDiff = diff;
    }
    w = next;
    if (maxDiff < 1e-10) break;
  }

  return w;
}

/**
 * Long-only maximum Sharpe ratio portfolio via projected gradient ascent with backtracking line search.
 */
export function optimizeMaxSharpe(
  expectedReturns: number[],
  cov: number[][],
  rf = 0,
  maxWeight?: number,
): number[] {
  const n = expectedReturns.length;
  if (n === 0) return [];
  if (n === 1) return [1];

  const excess = expectedReturns.map((r) => r - rf);
  const sharpeOf = (w: readonly number[]): number => {
    const vol = Math.sqrt(Math.max(1e-10, portfolioVariance(w, cov)));
    return dot(w, excess) / vol;
  };

  let w = projectSimplex(new Array<number>(n).fill(1 / n), maxWeight);
  let bestW = w;
  let bestS = sharpeOf(w);

  // Also check min-variance starting point when excess returns can be negative or small.
  const wMin = optimizeMinVariance(cov, maxWeight);
  const sMin = sharpeOf(wMin);
  if (sMin > bestS) {
    w = wMin;
    bestW = wMin;
    bestS = sMin;
  }

  for (let iter = 0; iter < 600; iter++) {
    const covW = matVec(cov, w);
    const variance = Math.max(1e-10, dot(w, covW));
    const vol = Math.sqrt(variance);
    const ret = dot(w, excess);
    const grad = excess.map((e, i) => e / vol - (ret * covW[i]!) / (variance * vol));

    let step = 0.5;
    let improved = false;
    let next = w;
    let nextS = bestS;
    while (step > 1e-7) {
      const candidate = projectSimplex(
        w.map((wi, i) => wi + step * grad[i]!),
        maxWeight,
      );
      const s = sharpeOf(candidate);
      if (s > bestS + 1e-12) {
        next = candidate;
        nextS = s;
        improved = true;
        break;
      }
      step *= 0.5;
    }

    if (!improved) break;
    let maxDiff = 0;
    for (let i = 0; i < n; i++) {
      const diff = Math.abs(next[i]! - w[i]!);
      if (diff > maxDiff) maxDiff = diff;
    }
    w = next;
    bestW = next;
    bestS = nextS;
    if (maxDiff < 1e-9) break;
  }

  return bestW;
}

/**
 * Equal-risk-contribution (risk parity) portfolio via iterative multiplicative risk-contribution scaling.
 */
export function optimizeRiskParity(cov: number[][]): number[] {
  const n = cov.length;
  if (n === 0) return [];
  if (n === 1) return [1];

  const targetShare = 1 / n;
  // Initialize with inverse-volatility weights for faster convergence.
  let w = normalizePositive(
    cov.map((row, i) => {
      const v = row[i] ?? 0;
      return v > EPS ? 1 / Math.sqrt(v) : 1;
    }),
  );

  for (let iter = 0; iter < 1500; iter++) {
    const covW = matVec(cov, w);
    const portVar = Math.max(EPS, dot(w, covW));
    let maxErr = 0;
    const updated = new Array<number>(n);

    for (let i = 0; i < n; i++) {
      const rcShare = (w[i]! * covW[i]!) / portVar;
      const err = Math.abs(rcShare - targetShare);
      if (err > maxErr) maxErr = err;
      const ratio = rcShare > EPS ? targetShare / rcShare : 1;
      updated[i] = Math.max(1e-8, w[i]! * Math.pow(ratio, 0.5));
    }

    w = normalizePositive(updated);
    if (maxErr < 1e-8) break;
  }

  return w;
}

/**
 * Black-Litterman allocation returning long-only simplex weights.
 * With no views, recovers the equilibrium market weights exactly.
 */
export function blackLitterman(
  marketWeights: number[],
  cov: number[][],
  views: BlackLittermanView[],
  riskAversion = 2.5,
  tau = 0.05,
): number[] {
  const n = marketWeights.length;
  if (n === 0) return [];
  if (n === 1) return [1];

  const wMkt = projectSimplex(marketWeights);
  const delta = riskAversion > EPS ? riskAversion : 2.5;
  const tauVal = tau > EPS ? tau : 0.05;

  // Implied equilibrium returns: pi = delta * Sigma * w_mkt
  const pi = matVec(cov, wMkt).map((v) => delta * v);

  const validViews = views.filter(
    (v) =>
      Number.isInteger(v.assetIdx) &&
      v.assetIdx >= 0 &&
      v.assetIdx < n &&
      Number.isFinite(v.expectedReturn) &&
      Number.isFinite(v.confidence),
  );

  let muBl = pi;
  let covBl: number[][] = cov.map((row) => [...row]);

  if (validViews.length > 0) {
    const k = validViews.length;
    const P: number[][] = Array.from({ length: k }, () => new Array<number>(n).fill(0));
    const Q: number[] = new Array<number>(k).fill(0);
    const omega: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));

    for (let r = 0; r < k; r++) {
      const v = validViews[r]!;
      P[r]![v.assetIdx] = 1;
      Q[r] = v.expectedReturn;
      const conf = clamp(v.confidence, 0.01, 0.999);
      const assetVar = Math.max(1e-8, cov[v.assetIdx]![v.assetIdx] ?? 0);
      omega[r]![r] = Math.max(1e-8, ((1 - conf) / conf) * tauVal * assetVar);
    }

    const tauCov = cov.map((row) => row.map((val) => val * tauVal));
    const Pt = transpose(P);
    const tauCovPt = matMul(tauCov, Pt);
    const S = matMul(P, tauCovPt).map((row, i) => row.map((val, j) => val + omega[i]![j]!));
    const Ppi = matVec(P, pi);
    const diffCol = Q.map((q, i) => [q - Ppi[i]!]);
    const SinvDiff = solveMatrix(S, diffCol).map((r) => r[0]!);
    const adjustment = matVec(tauCovPt, SinvDiff);
    muBl = pi.map((val, i) => val + adjustment[i]!);

    // Posterior covariance: Sigma + tau*Sigma - tau*Sigma*P^T * S^{-1} * P*tau*Sigma
    const SinvPTauCov = solveMatrix(S, transpose(tauCovPt));
    const covAdj = matMul(tauCovPt, SinvPTauCov);
    covBl = cov.map((row, i) => row.map((val, j) => val + tauCov[i]![j]! - covAdj[i]![j]!));
  }

  // Maximize utility: muBl^T w - (delta / 2) w^T covBl w over the long-only simplex.
  const L = Math.max(delta * matrixNormUpperBound(covBl), 1e-6);
  const step = 1 / L;
  let w = [...wMkt];

  for (let iter = 0; iter < 3000; iter++) {
    const covW = matVec(covBl, w);
    const grad = muBl.map((m, i) => m - delta * covW[i]!);
    const next = projectSimplex(w.map((wi, i) => wi + step * grad[i]!));
    let maxDiff = 0;
    for (let i = 0; i < n; i++) {
      const diff = Math.abs(next[i]! - w[i]!);
      if (diff > maxDiff) maxDiff = diff;
    }
    w = next;
    if (maxDiff < 1e-10) break;
  }

  return w;
}

/**
 * Traces the long-only efficient frontier from the minimum-variance portfolio
 * up to the maximum single-asset expected return.
 */
export function buildEfficientFrontier(
  expectedReturns: number[],
  cov: number[][],
  steps = 20,
): FrontierPoint[] {
  const n = expectedReturns.length;
  if (n === 0) return [];
  const count = Math.max(2, Math.floor(steps));
  const wMin = optimizeMinVariance(cov);
  const rMin = portfolioReturn(wMin, expectedReturns);
  const rMax = Math.max(...expectedReturns);

  if (n === 1 || Math.abs(rMax - rMin) < 1e-10) {
    const vol = portfolioVolatility(wMin, cov);
    return [{ targetReturn: rMin, volatility: vol, sharpe: vol > EPS ? rMin / vol : 0, weights: wMin }];
  }

  const baseL = matrixNormUpperBound(cov);
  const muNormSq = Math.max(dot(expectedReturns, expectedReturns), 1e-6);
  const points: FrontierPoint[] = [];

  for (let s = 0; s < count; s++) {
    const t = s / (count - 1);
    const rTarget = rMin + t * (rMax - rMin);

    let w: number[];
    if (s === 0) {
      w = wMin;
    } else if (s === count - 1) {
      const maxIdx = expectedReturns.indexOf(rMax);
      w = new Array<number>(n).fill(0);
      w[maxIdx] = 1;
    } else {
      // Augmented Lagrangian minimizing 0.5 * w^T cov w s.t. mu^T w >= rTarget, w in simplex.
      w = [...wMin];
      let lambda = 0;
      let rho = Math.max(baseL * 20, 1);

      for (let outer = 0; outer < 6; outer++) {
        const L = baseL + rho * muNormSq;
        const step = 1 / L;
        for (let iter = 0; iter < 1000; iter++) {
          const covW = matVec(cov, w);
          const violation = rTarget - dot(w, expectedReturns);
          const effective = Math.max(0, lambda + rho * violation);
          const grad = covW.map((c, i) => c - effective * expectedReturns[i]!);
          const next = projectSimplex(w.map((wi, i) => wi - step * grad[i]!));
          let maxDiff = 0;
          for (let i = 0; i < n; i++) {
            const diff = Math.abs(next[i]! - w[i]!);
            if (diff > maxDiff) maxDiff = diff;
          }
          w = next;
          if (maxDiff < 1e-9) break;
        }
        const violation = rTarget - dot(w, expectedReturns);
        lambda = Math.max(0, lambda + rho * violation);
        rho *= 4;
      }
    }

    const ret = portfolioReturn(w, expectedReturns);
    const vol = portfolioVolatility(w, cov);
    points.push({
      targetReturn: ret,
      volatility: vol,
      sharpe: vol > EPS ? ret / vol : 0,
      weights: w,
    });
  }

  return points.sort((a, b) => a.volatility - b.volatility || a.targetReturn - b.targetReturn);
}

function parseDayMs(iso: string): number {
  const day = iso.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return Date.parse(`${day}T12:00:00Z`);
  }
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function daysBetween(startIso: string, endIso: string): number {
  return Math.round((parseDayMs(endIso) - parseDayMs(startIso)) / DAY_MS);
}

interface OpenLot {
  lotId: string;
  tradeId: string;
  symbol: string;
  currency: string;
  acquireDate: string;
  originalQty: number;
  remainingQty: number;
  costBasisPerShare: number;
  seq: number;
}

/**
 * Reconstructs open tax lots, realised short/long-term P&L, and 30-day wash-sale flags.
 * Uses > 365 calendar days for long-term classification.
 */
export function buildTaxLots(
  trades: readonly TradeInput[],
  method: LotMethod,
  livePrices: Record<string, number>,
  todayIso: string,
): TaxLotResult {
  const active = trades
    .filter((t) => (t.status === undefined || t.status === "booked") && t.quantity > 0)
    .map((t, idx) => ({ ...t, symbol: t.symbol.trim().toUpperCase(), idx }))
    .sort((a, b) => a.tradeDate.localeCompare(b.tradeDate) || a.tradeId.localeCompare(b.tradeId) || a.idx - b.idx);

  const openBySymbol = new Map<string, OpenLot[]>();
  const buysBySymbol = new Map<string, { tradeId: string; tradeDate: string }[]>();
  let shortTerm = 0;
  let longTerm = 0;
  const washSales: WashSaleFlag[] = [];
  const washSeen = new Set<string>();

  for (const t of active) {
    if (t.side === "buy" || t.side === "cover") {
      const list = buysBySymbol.get(t.symbol) ?? [];
      list.push({ tradeId: t.tradeId, tradeDate: t.tradeDate });
      buysBySymbol.set(t.symbol, list);
    }
  }

  let seq = 0;
  for (const t of active) {
    const fees = Number.isFinite(t.fees) ? (t.fees ?? 0) : 0;
    if (t.side === "buy" || t.side === "cover") {
      const costPerShare = t.price + fees / t.quantity;
      const lots = openBySymbol.get(t.symbol) ?? [];
      lots.push({
        lotId: `lot_${t.tradeId}`,
        tradeId: t.tradeId,
        symbol: t.symbol,
        currency: t.currency ?? "GBP",
        acquireDate: t.tradeDate,
        originalQty: t.quantity,
        remainingQty: t.quantity,
        costBasisPerShare: costPerShare,
        seq: seq++,
      });
      openBySymbol.set(t.symbol, lots);
      continue;
    }

    // sell or short closes existing open lots for this symbol.
    const lots = openBySymbol.get(t.symbol);
    if (!lots || lots.length === 0) continue;

    const netProceedsPerShare = t.price - fees / t.quantity;
    let toClose = t.quantity;

    const order = [...lots].filter((l) => l.remainingQty > EPS);
    if (method === "FIFO") {
      order.sort((a, b) => a.acquireDate.localeCompare(b.acquireDate) || a.seq - b.seq);
    } else if (method === "LIFO") {
      order.sort((a, b) => b.acquireDate.localeCompare(a.acquireDate) || b.seq - a.seq);
    } else {
      // HIFO: highest cost basis first, breaking ties by earliest date.
      order.sort(
        (a, b) =>
          b.costBasisPerShare - a.costBasisPerShare ||
          a.acquireDate.localeCompare(b.acquireDate) ||
          a.seq - b.seq,
      );
    }

    let tradeRealisedLoss = 0;
    for (const lot of order) {
      if (toClose <= EPS) break;
      const matched = Math.min(toClose, lot.remainingQty);
      const pnl = matched * (netProceedsPerShare - lot.costBasisPerShare);
      const heldDays = Math.max(0, daysBetween(lot.acquireDate, t.tradeDate));
      if (heldDays > 365) longTerm += pnl;
      else shortTerm += pnl;
      if (pnl < 0) tradeRealisedLoss += Math.abs(pnl);
      lot.remainingQty -= matched;
      toClose -= matched;
    }

    if (tradeRealisedLoss > EPS) {
      const buys = buysBySymbol.get(t.symbol) ?? [];
      for (const b of buys) {
        if (b.tradeId === t.tradeId) continue;
        const apart = Math.abs(daysBetween(t.tradeDate, b.tradeDate));
        if (apart <= 30) {
          const key = `${t.tradeId}:${b.tradeId}`;
          if (!washSeen.has(key)) {
            washSeen.add(key);
            washSales.push({
              symbol: t.symbol,
              sellTradeId: t.tradeId,
              sellDate: t.tradeDate,
              buyTradeId: b.tradeId,
              buyDate: b.tradeDate,
              lossAmount: tradeRealisedLoss,
              daysApart: apart,
            });
          }
        }
      }
    }
  }

  const remaining: TaxLot[] = [];
  for (const lots of openBySymbol.values()) {
    for (const l of lots) {
      if (l.remainingQty <= EPS) continue;
      const livePx = livePrices[l.symbol] ?? livePrices[l.symbol.toLowerCase()];
      const currentPrice = livePx !== undefined && Number.isFinite(livePx) ? livePx : l.costBasisPerShare;
      const costBasisTotal = l.remainingQty * l.costBasisPerShare;
      const marketValue = l.remainingQty * currentPrice;
      const holdingDays = Math.max(0, daysBetween(l.acquireDate, todayIso));
      remaining.push({
        lotId: l.lotId,
        tradeId: l.tradeId,
        symbol: l.symbol,
        currency: l.currency,
        acquireDate: l.acquireDate,
        quantity: l.originalQty,
        remainingQty: l.remainingQty,
        costBasisPerShare: l.costBasisPerShare,
        costBasisTotal,
        currentPrice,
        marketValue,
        unrealisedPnl: marketValue - costBasisTotal,
        holdingDays,
        term: holdingDays > 365 ? "long" : "short",
      });
    }
  }

  remaining.sort((a, b) => a.symbol.localeCompare(b.symbol) || a.acquireDate.localeCompare(b.acquireDate));
  washSales.sort((a, b) => b.sellDate.localeCompare(a.sellDate) || a.symbol.localeCompare(b.symbol));

  return {
    lots: remaining,
    realisedSummary: { shortTerm, longTerm },
    washSales,
  };
}
