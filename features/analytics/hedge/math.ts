import type { Bar } from "@shared/api";

export interface ReturnPoint {
  date: string;
  r: number;
}

/** Simple daily returns from sorted daily bars. */
export function dailyReturns(bars: readonly Bar[]): ReturnPoint[] {
  const out: ReturnPoint[] = [];
  for (let i = 1; i < bars.length; i++) {
    const prev = bars[i - 1]!.close;
    const cur = bars[i]!.close;
    if (prev > 0 && cur > 0) out.push({ date: bars[i]!.date, r: (cur - prev) / prev });
  }
  return out;
}

/** Aligns two return series by date, keeping at most the last `window` common days. */
export function alignReturns(a: readonly ReturnPoint[], b: readonly ReturnPoint[], window = 252): { x: number[]; y: number[] } {
  const mapB = new Map(b.map((p) => [p.date, p.r]));
  const pairs: [number, number][] = [];
  for (const p of a) {
    const rb = mapB.get(p.date);
    if (rb !== undefined) pairs.push([p.r, rb]);
  }
  const sliced = pairs.slice(-window);
  return { x: sliced.map((p) => p[0]), y: sliced.map((p) => p[1]) };
}

export interface RegressionStats {
  n: number;
  beta: number;
  corr: number;
  r2: number;
  assetVol: number;
  benchVol: number;
  /** Residual annualised volatility after applying the beta hedge. */
  hedgedVol: number;
  /** Vol reduction fraction: 1 - sqrt(1 - R^2). */
  efficiency: number;
}

/** Computes OLS beta of `asset` on `bench`, correlation, R², and annualised vols (252 trading days). */
export function regressReturns(asset: readonly number[], bench: readonly number[]): RegressionStats | null {
  const n = Math.min(asset.length, bench.length);
  if (n < 5) return null;
  let meanA = 0, meanB = 0;
  for (let i = 0; i < n; i++) {
    meanA += asset[i]!;
    meanB += bench[i]!;
  }
  meanA /= n;
  meanB /= n;

  let cov = 0, varA = 0, varB = 0;
  for (let i = 0; i < n; i++) {
    const da = asset[i]! - meanA;
    const db = bench[i]! - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
  }
  if (varB <= 0 || varA <= 0) return null;
  const denom = n - 1;
  const beta = cov / varB;
  const corr = cov / Math.sqrt(varA * varB);
  const r2 = corr * corr;
  const assetVol = Math.sqrt((varA / denom) * 252);
  const benchVol = Math.sqrt((varB / denom) * 252);
  const hedgedVol = assetVol * Math.sqrt(Math.max(0, 1 - r2));
  const efficiency = 1 - Math.sqrt(Math.max(0, 1 - r2));
  return { n, beta, corr, r2, assetVol, benchVol, hedgedVol, efficiency };
}

/** Standard normal CDF using Abramowitz & Stegun approximation (max error < 7.5e-8). */
export function normCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly =
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) *
    Math.exp(-z * z);
  return 0.5 * (1 + sign * (1 - poly));
}

/** Standard normal PDF. */
export function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

export interface BsResult {
  price: number;
  delta: number;
  gamma: number;
  vega: number; // per 1% vol move
  theta: number; // per calendar day
}

/** Black-Scholes European option price and Greeks (non-dividend-paying or continuous yield q). */
export function blackScholes(
  kind: "call" | "put",
  spot: number,
  strike: number,
  years: number,
  vol: number,
  rate = 0.045,
  divYield = 0,
): BsResult {
  if (!(spot > 0) || !(strike > 0)) return { price: 0, delta: 0, gamma: 0, vega: 0, theta: 0 };
  if (years <= 0 || vol <= 0) {
    const intrinsic = kind === "call" ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
    const delta = kind === "call" ? (spot > strike ? 1 : 0) : spot < strike ? -1 : 0;
    return { price: intrinsic, delta, gamma: 0, vega: 0, theta: 0 };
  }
  const sqrtT = Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + (rate - divYield + 0.5 * vol * vol) * years) / (vol * sqrtT);
  const d2 = d1 - vol * sqrtT;
  const df = Math.exp(-rate * years);
  const dq = Math.exp(-divYield * years);
  const pdf = normPdf(d1);

  if (kind === "call") {
    const price = spot * dq * normCdf(d1) - strike * df * normCdf(d2);
    const delta = dq * normCdf(d1);
    const gamma = (dq * pdf) / (spot * vol * sqrtT);
    const vega = (spot * dq * pdf * sqrtT) / 100;
    const theta =
      (-(spot * dq * pdf * vol) / (2 * sqrtT) - rate * strike * df * normCdf(d2) + divYield * spot * dq * normCdf(d1)) /
      365;
    return { price, delta, gamma, vega, theta };
  }
  const price = strike * df * normCdf(-d2) - spot * dq * normCdf(-d1);
  const delta = dq * (normCdf(d1) - 1);
  const gamma = (dq * pdf) / (spot * vol * sqrtT);
  const vega = (spot * dq * pdf * sqrtT) / 100;
  const theta =
    (-(spot * dq * pdf * vol) / (2 * sqrtT) + rate * strike * df * normCdf(-d2) - divYield * spot * dq * normCdf(-d1)) /
    365;
  return { price, delta, gamma, vega, theta };
}

export type PayoffStructure = "put" | "collar" | "put_spread" | "pair";

export interface PayoffSummary {
  netCostPerShare: number;
  netCostPct: number;
  netCostTotal: number;
  netDelta: number;
  breakevenSpot: number | null;
  maxLossTotal: number | null;
  maxGainTotal: number | null;
  points: { spot: number; unhedged: number; hedged: number }[];
}

/** Builds expiry P&L curves for a long stock position plus a selected hedge structure. */
export function buildPayoff(input: {
  structure: PayoffStructure;
  spot: number;
  shares: number;
  putStrike: number;
  lowerPutStrike: number;
  callStrike: number;
  days: number;
  vol: number;
  rate: number;
  betaRatio?: number;
}): PayoffSummary {
  const { structure, spot, shares, putStrike, lowerPutStrike, callStrike, days, vol, rate, betaRatio = 1 } = input;
  const years = Math.max(1 / 365, days / 365);

  let netCostPerShare: number;
  let hedgeDelta: number;
  if (structure === "put") {
    const p = blackScholes("put", spot, putStrike, years, vol, rate);
    netCostPerShare = p.price;
    hedgeDelta = p.delta;
  } else if (structure === "collar") {
    const p = blackScholes("put", spot, putStrike, years, vol, rate);
    const c = blackScholes("call", spot, callStrike, years, vol, rate);
    netCostPerShare = p.price - c.price;
    hedgeDelta = p.delta - c.delta;
  } else if (structure === "put_spread") {
    const pLong = blackScholes("put", spot, putStrike, years, vol, rate);
    const pShort = blackScholes("put", spot, lowerPutStrike, years, vol, rate);
    netCostPerShare = pLong.price - pShort.price;
    hedgeDelta = pLong.delta - pShort.delta;
  } else {
    // Beta-neutral short pair: zero upfront option cost, reduces net delta by betaRatio.
    netCostPerShare = 0;
    hedgeDelta = -betaRatio;
  }

  const points: { spot: number; unhedged: number; hedged: number }[] = [];
  const steps = 40;
  const lo = spot * 0.6;
  const hi = spot * 1.4;
  for (let i = 0; i <= steps; i++) {
    const s = lo + ((hi - lo) * i) / steps;
    const stockPnl = (s - spot) * shares;
    let hedgePnl: number;
    if (structure === "put") {
      hedgePnl = (Math.max(0, putStrike - s) - netCostPerShare) * shares;
    } else if (structure === "collar") {
      hedgePnl = (Math.max(0, putStrike - s) - Math.max(0, s - callStrike) - netCostPerShare) * shares;
    } else if (structure === "put_spread") {
      hedgePnl = (Math.max(0, putStrike - s) - Math.max(0, lowerPutStrike - s) - netCostPerShare) * shares;
    } else {
      hedgePnl = -(s - spot) * shares * betaRatio;
    }
    points.push({ spot: Number(s.toFixed(2)), unhedged: stockPnl, hedged: stockPnl + hedgePnl });
  }

  const netCostTotal = netCostPerShare * shares;
  const netCostPct = spot > 0 ? (netCostPerShare / spot) * 100 : 0;
  const maxLossTotal =
    structure === "put" || structure === "collar"
      ? (putStrike - spot - netCostPerShare) * shares
      : null;
  const maxGainTotal = structure === "collar" ? (callStrike - spot - netCostPerShare) * shares : null;
  const breakevenSpot = structure === "pair" ? null : spot + netCostPerShare;

  return {
    netCostPerShare,
    netCostPct,
    netCostTotal,
    netDelta: 1 + hedgeDelta,
    breakevenSpot,
    maxLossTotal,
    maxGainTotal,
    points,
  };
}
