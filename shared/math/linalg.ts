/**
 * Pure, zero-dependency linear algebra and multivariate regression helpers
 * shared across RISK (orthogonalised multi-factor model), COMM (commodity betas),
 * and CORR (hierarchical clustering / PCA).
 */

export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i] ?? 0;
  return sum / values.length;
}

/** Sample variance (ddof = 1 by default). */
export function variance(values: readonly number[], ddof = 1): number {
  const n = values.length;
  if (n <= ddof) return 0;
  const m = mean(values);
  let ss = 0;
  for (let i = 0; i < n; i++) {
    const d = (values[i] ?? 0) - m;
    ss += d * d;
  }
  return ss / (n - ddof);
}

export function stdDev(values: readonly number[], ddof = 1): number {
  return Math.sqrt(Math.max(0, variance(values, ddof)));
}

export function dot(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += (a[i] ?? 0) * (b[i] ?? 0);
  return sum;
}

export function transpose(matrix: readonly (readonly number[])[]): number[][] {
  const rows = matrix.length;
  if (rows === 0) return [];
  const cols = matrix[0]?.length ?? 0;
  const out: number[][] = Array.from({ length: cols }, () => new Array<number>(rows).fill(0));
  for (let i = 0; i < rows; i++) {
    const row = matrix[i]!;
    for (let j = 0; j < cols; j++) out[j]![i] = row[j] ?? 0;
  }
  return out;
}

export function matmul(A: readonly (readonly number[])[], B: readonly (readonly number[])[]): number[][] {
  const m = A.length;
  const k = A[0]?.length ?? 0;
  const n = B[0]?.length ?? 0;
  const out: number[][] = Array.from({ length: m }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < m; i++) {
    const ai = A[i]!;
    const oi = out[i]!;
    for (let p = 0; p < k; p++) {
      const aip = ai[p] ?? 0;
      if (aip === 0) continue;
      const bp = B[p]!;
      for (let j = 0; j < n; j++) oi[j]! += aip * (bp[j] ?? 0);
    }
  }
  return out;
}

/**
 * Solves A * x = b via Gaussian elimination with partial pivoting.
 * Returns null if A is singular or poorly conditioned.
 */
export function solveLinear(A: readonly (readonly number[])[], b: readonly number[]): number[] | null {
  const n = A.length;
  if (n === 0 || b.length !== n) return null;
  const M: number[][] = A.map((row, i) => [...row, b[i] ?? 0]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(M[col]![col] ?? 0);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r]![col] ?? 0);
      if (v > pivotAbs) {
        pivotAbs = v;
        pivotRow = r;
      }
    }
    if (pivotAbs < 1e-14) return null;
    if (pivotRow !== col) {
      const tmp = M[col]!;
      M[col] = M[pivotRow]!;
      M[pivotRow] = tmp;
    }
    const diag = M[col]![col]!;
    for (let r = col + 1; r < n; r++) {
      const factor = (M[r]![col] ?? 0) / diag;
      M[r]![col] = 0;
      for (let c = col + 1; c <= n; c++) {
        M[r]![c]! -= factor * (M[col]![c] ?? 0);
      }
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let rhs = M[i]![n] ?? 0;
    for (let j = i + 1; j < n; j++) rhs -= (M[i]![j] ?? 0) * x[j]!;
    x[i] = rhs / M[i]![i]!;
  }
  return x;
}

/** Inverts a square matrix via Gauss-Jordan elimination with partial pivoting. */
export function invertMatrix(A: readonly (readonly number[])[]): number[][] | null {
  const n = A.length;
  if (n === 0) return null;
  const M: number[][] = A.map((row, i) => {
    const aug = new Array<number>(2 * n).fill(0);
    for (let j = 0; j < n; j++) aug[j] = row[j] ?? 0;
    aug[n + i] = 1;
    return aug;
  });

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(M[col]![col] ?? 0);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r]![col] ?? 0);
      if (v > pivotAbs) {
        pivotAbs = v;
        pivotRow = r;
      }
    }
    if (pivotAbs < 1e-14) return null;
    if (pivotRow !== col) {
      const tmp = M[col]!;
      M[col] = M[pivotRow]!;
      M[pivotRow] = tmp;
    }
    const diag = M[col]![col]!;
    for (let c = 0; c < 2 * n; c++) M[col]![c]! /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r]![col] ?? 0;
      if (factor === 0) continue;
      for (let c = 0; c < 2 * n; c++) M[r]![c]! -= factor * (M[col]![c] ?? 0);
    }
  }

  return M.map((row) => row.slice(n));
}

export interface OlsResult {
  n: number;
  alpha: number;
  betas: number[];
  alphaSe: number;
  se: number[];
  alphaT: number;
  tStats: number[];
  residuals: number[];
  r2: number;
  adjR2: number;
  residStd: number;
}

/**
 * Multivariate OLS regression of y (length n) on columns of X (each column is length n).
 * Pass includeIntercept = false for zero-intercept regression.
 */
export function ols(
  y: readonly number[],
  columns: readonly (readonly number[])[],
  includeIntercept = true,
): OlsResult | null {
  const n = y.length;
  const k = columns.length;
  const p = k + (includeIntercept ? 1 : 0);
  if (n === 0 || p === 0 || n <= p) return null;
  for (const col of columns) {
    if (col.length !== n) return null;
  }

  const design: number[][] = Array.from({ length: n }, (_, i) => {
    const row = new Array<number>(p);
    let offset = 0;
    if (includeIntercept) {
      row[0] = 1;
      offset = 1;
    }
    for (let j = 0; j < k; j++) row[offset + j] = columns[j]![i] ?? 0;
    return row;
  });

  const Xt = transpose(design);
  const XtX = matmul(Xt, design);
  const Xty = Xt.map((row) => dot(row, y));

  const coef = solveLinear(XtX, Xty);
  if (!coef) return null;

  const residuals = new Array<number>(n);
  let sse = 0;
  for (let i = 0; i < n; i++) {
    const yHat = dot(design[i]!, coef);
    const e = (y[i] ?? 0) - yHat;
    residuals[i] = e;
    sse += e * e;
  }

  const yMean = includeIntercept ? mean(y) : 0;
  let sst = 0;
  for (let i = 0; i < n; i++) {
    const d = (y[i] ?? 0) - yMean;
    sst += d * d;
  }

  const df = n - p;
  const sigma2 = df > 0 ? sse / df : 0;
  const residStd = Math.sqrt(Math.max(0, sigma2));
  const r2 = sst > 1e-18 ? Math.max(0, Math.min(1, 1 - sse / sst)) : 0;
  const adjR2 = df > 0 && n > 1 ? 1 - (1 - r2) * ((n - (includeIntercept ? 1 : 0)) / df) : r2;

  const xtxInv = invertMatrix(XtX);
  const allSe = xtxInv
    ? coef.map((_, i) => Math.sqrt(Math.max(0, sigma2 * (xtxInv[i]?.[i] ?? 0))))
    : coef.map(() => Number.NaN);
  const allT = coef.map((c, i) => {
    const s = allSe[i] ?? Number.NaN;
    return Number.isFinite(s) && s > 1e-18 ? c / s : 0;
  });

  const offset = includeIntercept ? 1 : 0;
  return {
    n,
    alpha: includeIntercept ? coef[0]! : 0,
    betas: coef.slice(offset),
    alphaSe: includeIntercept ? allSe[0]! : 0,
    se: allSe.slice(offset),
    alphaT: includeIntercept ? allT[0]! : 0,
    tStats: allT.slice(offset),
    residuals,
    r2,
    adjR2,
    residStd,
  };
}

export function pearsonCorr(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;
  const ma = mean(a.slice(0, n));
  const mb = mean(b.slice(0, n));
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const da = (a[i] ?? 0) - ma;
    const db = (b[i] ?? 0) - mb;
    sxy += da * db;
    sxx += da * da;
    syy += db * db;
  }
  const denom = Math.sqrt(sxx * syy);
  return denom < 1e-18 ? 0 : Math.max(-1, Math.min(1, sxy / denom));
}

export function correlationMatrix(series: readonly (readonly number[])[]): number[][] {
  const k = series.length;
  const out: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  for (let i = 0; i < k; i++) {
    out[i]![i] = 1;
    for (let j = i + 1; j < k; j++) {
      const r = pearsonCorr(series[i]!, series[j]!);
      out[i]![j] = r;
      out[j]![i] = r;
    }
  }
  return out;
}

export interface OrthogonalisationResult {
  /** Zero-mean orthogonalised factor series in the same order as input. */
  orthogonal: number[][];
  /** Projection loadings: loadings[i][j] is the beta of factor i on orthogonal factor j (j < i). */
  loadings: number[][];
  /** Pairwise correlation matrix of the orthogonalised factors (off-diagonals ~ 0). */
  correlations: number[][];
}

/**
 * Sequential Gram-Schmidt orthogonalisation via OLS projection.
 * Each factor is demeaned and regressed on all previously orthogonalised factors;
 * the residual becomes the new orthogonal factor.
 */
export function gramSchmidtOrthogonalise(factors: readonly (readonly number[])[]): OrthogonalisationResult {
  const k = factors.length;
  if (k === 0) return { orthogonal: [], loadings: [], correlations: [] };
  const n = factors[0]!.length;
  const orthogonal: number[][] = [];
  const loadings: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));

  for (let i = 0; i < k; i++) {
    const raw = factors[i]!;
    const m = mean(raw);
    const centered = raw.map((v) => v - m);
    if (i === 0) {
      orthogonal.push(centered);
      loadings[0]![0] = 1;
      continue;
    }
    // Project centered onto already-orthogonal basis vectors sequentially.
    const resid = centered.slice();
    for (let j = 0; j < i; j++) {
      const basis = orthogonal[j]!;
      const denom = dot(basis, basis);
      const coef = denom > 1e-18 ? dot(resid, basis) / denom : 0;
      loadings[i]![j] = coef;
      for (let t = 0; t < n; t++) resid[t]! -= coef * basis[t]!;
    }
    const rm = mean(resid);
    orthogonal.push(resid.map((v) => v - rm));
    loadings[i]![i] = 1;
  }

  return {
    orthogonal,
    loadings,
    correlations: correlationMatrix(orthogonal),
  };
}

export interface EigenResult {
  /** Eigenvalues sorted descending. */
  values: number[];
  /** Eigenvectors as columns (vectors[row][col] corresponds to values[col]). */
  vectors: number[][];
}

/**
 * Symmetric matrix eigendecomposition via cyclic Jacobi rotations.
 * Returns eigenvalues sorted descending and orthonormal eigenvectors as columns.
 */
export function jacobiEigen(symMatrix: readonly (readonly number[])[], maxIter = 100): EigenResult {
  const n = symMatrix.length;
  if (n === 0) return { values: [], vectors: [] };
  const A: number[][] = symMatrix.map((row) => row.slice());
  const V: number[][] = Array.from({ length: n }, (_, i) => {
    const row = new Array<number>(n).fill(0);
    row[i] = 1;
    return row;
  });

  const maxSweeps = Math.max(20, maxIter);
  for (let iter = 0; iter < maxSweeps; iter++) {
    let p = 0;
    let q = 1;
    let maxOff = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const val = Math.abs(A[i]![j] ?? 0);
        if (val > maxOff) {
          maxOff = val;
          p = i;
          q = j;
        }
      }
    }
    if (maxOff < 1e-12) break;

    const app = A[p]![p]!;
    const aqq = A[q]![q]!;
    const apq = A[p]![q]!;
    const phi = Math.abs(app - aqq) < 1e-15 ? Math.PI / 4 : 0.5 * Math.atan2(2 * apq, aqq - app);
    const c = Math.cos(phi);
    const s = Math.sin(phi);

    for (let i = 0; i < n; i++) {
      if (i === p || i === q) continue;
      const aip = A[i]![p]!;
      const aiq = A[i]![q]!;
      A[i]![p] = c * aip - s * aiq;
      A[p]![i] = A[i]![p]!;
      A[i]![q] = s * aip + c * aiq;
      A[q]![i] = A[i]![q]!;
    }

    A[p]![p] = c * c * app - 2 * s * c * apq + s * s * aqq;
    A[q]![q] = s * s * app + 2 * s * c * apq + c * c * aqq;
    A[p]![q] = 0;
    A[q]![p] = 0;

    for (let i = 0; i < n; i++) {
      const vip = V[i]![p]!;
      const viq = V[i]![q]!;
      V[i]![p] = c * vip - s * viq;
      V[i]![q] = s * vip + c * viq;
    }
  }

  const pairs = A.map((row, i) => ({ value: row[i] ?? 0, index: i })).sort((a, b) => b.value - a.value);
  const values = pairs.map((item) => item.value);
  const vectors: number[][] = Array.from({ length: n }, (_, row) =>
    pairs.map((item) => V[row]![item.index] ?? 0),
  );
  return { values, vectors };
}

const INV_SQRT_2PI = 1 / Math.sqrt(2 * Math.PI);

/** Standard normal probability density function. */
export function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) * INV_SQRT_2PI;
}

/** Standard normal cumulative distribution function (Abramowitz & Stegun approximation). */
export function normCdf(x: number): number {
  const s = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly =
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
    t *
    Math.exp(-z * z);
  return 0.5 * (1 + s * (1 - poly));
}
