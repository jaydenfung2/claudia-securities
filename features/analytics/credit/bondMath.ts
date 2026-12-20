/**
 * Pure fixed-income bond pricing, yield-to-maturity solver, duration/convexity/DV01,
 * spread-shift sensitivity, and credit ratio analytics.
 */

export type CouponFrequency = 1 | 2 | 4;

export interface BondParams {
  face: number;
  /** Annual coupon rate as a percentage (e.g. 5 for 5%). */
  couponRatePct: number;
  /** Remaining time to maturity in years (> 0). */
  maturityYears: number;
  /** Coupon payments per year: 1 (annual), 2 (semi-annual), 4 (quarterly). */
  frequency: CouponFrequency;
  /** Accrued interest in currency units (defaults to 0, i.e. pricing on a coupon date). */
  accruedInterest?: number;
}

export interface BondCashflow {
  period: number;
  timeYears: number;
  coupon: number;
  principal: number;
  total: number;
  pv: number;
  weight: number;
}

export interface BondPriceResult {
  dirtyPrice: number;
  cleanPrice: number;
  accruedInterest: number;
  cashflows: BondCashflow[];
}

export interface BondAnalytics extends BondPriceResult {
  ytmPct: number;
  currentYieldPct: number;
  macaulayDuration: number;
  modifiedDuration: number;
  convexity: number;
  /** Price sensitivity per 1bp yield change per 100 face (positive magnitude). */
  dv01Per100: number;
  /** Central finite-difference DV01 per 100 face across +/- 0.5bp. */
  dv01FinitePer100: number;
}

export interface SpreadShiftRow {
  shiftBps: number;
  newYtmPct: number;
  newPrice: number;
  exactPnl: number;
  exactPnlPct: number;
  durApproxPnl: number;
  durConvApproxPnl: number;
  convError: number;
}

export const SPREAD_SHIFTS_BPS = [-100, -50, -25, 25, 50, 100] as const;

function validateParams(params: BondParams): {
  face: number;
  couponRate: number;
  maturityYears: number;
  frequency: CouponFrequency;
  accrued: number;
} {
  const face = params.face;
  const couponRate = params.couponRatePct / 100;
  const maturityYears = params.maturityYears;
  const frequency = params.frequency;
  const accrued = params.accruedInterest ?? 0;
  if (!Number.isFinite(face) || face <= 0) throw new RangeError("Face value must be > 0.");
  if (!Number.isFinite(couponRate) || couponRate < 0) throw new RangeError("Coupon rate must be >= 0.");
  if (!Number.isFinite(maturityYears) || maturityYears <= 0) throw new RangeError("Maturity must be > 0.");
  if (frequency !== 1 && frequency !== 2 && frequency !== 4) throw new RangeError("Frequency must be 1, 2, or 4.");
  if (!Number.isFinite(accrued) || accrued < 0) throw new RangeError("Accrued interest must be >= 0.");
  return { face, couponRate, maturityYears, frequency, accrued };
}

/**
 * Generates positive future cashflow times in years by stepping backwards from maturity
 * in increments of 1/frequency. Handles both exact and fractional maturities.
 */
function buildSchedule(
  face: number,
  couponRate: number,
  maturityYears: number,
  frequency: CouponFrequency,
): Array<{ period: number; timeYears: number; coupon: number; principal: number; total: number }> {
  if (couponRate === 0) {
    return [{ period: 1, timeYears: maturityYears, coupon: 0, principal: face, total: face }];
  }
  const dt = 1 / frequency;
  const coupon = (face * couponRate) / frequency;
  const times: number[] = [];
  let t = maturityYears;
  const eps = 1e-9;
  // Guard against degenerate loops on very long maturities.
  const maxPeriods = Math.ceil(maturityYears * frequency) + 2;
  while (t > eps && times.length < maxPeriods) {
    times.push(t);
    t -= dt;
  }
  times.reverse();
  if (times.length === 0) times.push(maturityYears);
  return times.map((timeYears, idx) => {
    const isLast = idx === times.length - 1;
    const principal = isLast ? face : 0;
    return {
      period: idx + 1,
      timeYears,
      coupon,
      principal,
      total: coupon + principal,
    };
  });
}

/** Standard discrete-compounded dirty & clean price given annualised YTM (%). */
export function priceFromYtm(params: BondParams, ytmPct: number): BondPriceResult {
  const { face, couponRate, maturityYears, frequency, accrued } = validateParams(params);
  if (!Number.isFinite(ytmPct)) throw new RangeError("YTM must be finite.");
  const y = ytmPct / 100;
  const base = 1 + y / frequency;
  if (base <= 0) throw new RangeError(`YTM ${ytmPct}% is below compounding floor.`);

  const sched = buildSchedule(face, couponRate, maturityYears, frequency);
  let dirtyPrice = 0;
  const raw: Array<{ period: number; timeYears: number; coupon: number; principal: number; total: number; pv: number }> = [];
  for (const cf of sched) {
    const df = Math.pow(base, -cf.timeYears * frequency);
    const pv = cf.total * df;
    dirtyPrice += pv;
    raw.push({ ...cf, pv });
  }
  const cashflows: BondCashflow[] = raw.map((cf) => ({
    ...cf,
    weight: dirtyPrice > 0 ? cf.pv / dirtyPrice : 0,
  }));
  return {
    dirtyPrice,
    cleanPrice: dirtyPrice - accrued,
    accruedInterest: accrued,
    cashflows,
  };
}

/** Analytical dirty price derivative dP/dy (where y is decimal yield, not %). */
function priceAndDerivative(
  sched: Array<{ timeYears: number; total: number }>,
  y: number,
  frequency: CouponFrequency,
): { price: number; dPriceDy: number } {
  const base = 1 + y / frequency;
  let price = 0;
  let dPriceDy = 0;
  for (const cf of sched) {
    const n = cf.timeYears * frequency;
    const df = Math.pow(base, -n);
    const pv = cf.total * df;
    price += pv;
    dPriceDy -= (cf.timeYears * pv) / base;
  }
  return { price, dPriceDy };
}

/**
 * Solves annualised YTM (%) from a target clean price (dirty = clean + accrued).
 * Uses Newton-Raphson with analytical derivative and automatic bisection fallback.
 */
export function ytmFromPrice(
  params: BondParams,
  targetCleanPrice: number,
  opts: { tol?: number; maxIter?: number } = {},
): number {
  const { face, couponRate, maturityYears, frequency, accrued } = validateParams(params);
  if (!Number.isFinite(targetCleanPrice)) throw new RangeError("Target price must be finite.");
  const targetDirty = targetCleanPrice + accrued;
  if (targetDirty <= 0) throw new RangeError("Target dirty price must be > 0.");

  const tol = opts.tol ?? 1e-12;
  const maxIter = opts.maxIter ?? 100;
  const sched = buildSchedule(face, couponRate, maturityYears, frequency);
  const floorY = -frequency * 0.99;

  // Exact closed form for zero-coupon bonds.
  if (couponRate === 0) {
    const ratio = face / targetDirty;
    const y = frequency * (Math.pow(ratio, 1 / (maturityYears * frequency)) - 1);
    return y * 100;
  }

  // Initial guess: standard YTM approximation.
  const annualCoupon = face * couponRate;
  const approx = (annualCoupon + (face - targetDirty) / maturityYears) / ((face + targetDirty) / 2);
  let y = Math.max(floorY + 1e-4, Math.min(2.0, Number.isFinite(approx) ? approx : couponRate));

  // Phase 1: Newton-Raphson.
  for (let i = 0; i < maxIter; i++) {
    const { price, dPriceDy } = priceAndDerivative(sched, y, frequency);
    const err = price - targetDirty;
    if (Math.abs(err) <= tol * Math.max(1, targetDirty)) return y * 100;
    if (!Number.isFinite(dPriceDy) || Math.abs(dPriceDy) < 1e-14) break;
    const next = y - err / dPriceDy;
    if (!Number.isFinite(next) || next <= floorY || next > 50) break;
    if (Math.abs(next - y) <= tol) {
      const check = priceAndDerivative(sched, next, frequency).price;
      if (Math.abs(check - targetDirty) <= tol * 100 * Math.max(1, targetDirty)) return next * 100;
      y = next;
      continue;
    }
    y = next;
  }

  // Phase 2: Bracketed bisection fallback.
  let lo = Math.max(floorY + 1e-6, -0.5);
  let hi = 2.0;
  const evalErr = (rate: number) => priceAndDerivative(sched, rate, frequency).price - targetDirty;

  while (evalErr(lo) < 0 && lo > floorY + 1e-8) {
    lo = Math.max(floorY + 1e-8, lo - (lo - floorY) * 0.5);
    if (lo <= floorY + 1e-8) break;
  }
  while (evalErr(hi) > 0 && hi < 50) {
    hi *= 2;
  }

  const fLo = evalErr(lo);
  const fHi = evalErr(hi);
  if (fLo < 0 || fHi > 0) {
    throw new RangeError("Could not bracket YTM for the given price.");
  }

  for (let i = 0; i < 200; i++) {
    const mid = 0.5 * (lo + hi);
    const fMid = evalErr(mid);
    if (Math.abs(fMid) <= tol * Math.max(1, targetDirty) || Math.abs(hi - lo) <= tol) {
      return mid * 100;
    }
    if (fMid > 0) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi) * 100;
}

/** Computes full pricing, duration, convexity, and DV01 analytics for a bond at a given YTM (%). */
export function bondAnalytics(params: BondParams, ytmPct: number): BondAnalytics {
  const { face, couponRate, frequency } = validateParams(params);
  const priced = priceFromYtm(params, ytmPct);
  const y = ytmPct / 100;
  const base = 1 + y / frequency;

  let weightedT = 0;
  let convSum = 0;
  for (const cf of priced.cashflows) {
    weightedT += cf.timeYears * cf.pv;
    convSum += cf.pv * cf.timeYears * (cf.timeYears + 1 / frequency);
  }

  const macaulayDuration = priced.dirtyPrice > 0 ? weightedT / priced.dirtyPrice : 0;
  const modifiedDuration = macaulayDuration / base;
  const convexity = priced.dirtyPrice > 0 ? convSum / (priced.dirtyPrice * base * base) : 0;

  const dirtyPer100 = (priced.dirtyPrice / face) * 100;
  const dv01Per100 = modifiedDuration * dirtyPer100 * 0.0001;

  // Central finite difference across +/- 0.5bp (= 1bp total move).
  const pDown = priceFromYtm(params, ytmPct - 0.005).dirtyPrice;
  const pUp = priceFromYtm(params, ytmPct + 0.005).dirtyPrice;
  const dv01FinitePer100 = ((pDown - pUp) / face) * 100;

  const annualCoupon = face * couponRate;
  const currentYieldPct = priced.cleanPrice > 0 ? (annualCoupon / priced.cleanPrice) * 100 : 0;

  return {
    ...priced,
    ytmPct,
    currentYieldPct,
    macaulayDuration,
    modifiedDuration,
    convexity,
    dv01Per100,
    dv01FinitePer100,
  };
}

/** Computes spread/yield shift P&L sensitivity table vs exact repricing. */
export function spreadShiftTable(
  params: BondParams,
  baseYtmPct: number,
  shiftsBps: readonly number[] = SPREAD_SHIFTS_BPS,
): SpreadShiftRow[] {
  const base = bondAnalytics(params, baseYtmPct);
  const minAllowedPct = -params.frequency * 99;
  return shiftsBps.map((shiftBps) => {
    const newYtmPct = Math.max(minAllowedPct + 0.01, baseYtmPct + shiftBps / 100);
    const dy = (newYtmPct - baseYtmPct) / 100;
    const newPrice = priceFromYtm(params, newYtmPct).cleanPrice;
    const exactPnl = newPrice - base.cleanPrice;
    const exactPnlPct = base.dirtyPrice > 0 ? (exactPnl / base.dirtyPrice) * 100 : 0;
    const durApproxPnl = -base.modifiedDuration * base.dirtyPrice * dy;
    const durConvApproxPnl = base.dirtyPrice * (-base.modifiedDuration * dy + 0.5 * base.convexity * dy * dy);
    return {
      shiftBps,
      newYtmPct,
      newPrice,
      exactPnl,
      exactPnlPct,
      durApproxPnl,
      durConvApproxPnl,
      convError: exactPnl - durApproxPnl,
    };
  });
}

export interface DateValuePoint {
  date: string;
  value: number;
}

export interface RatioStats {
  last: number | null;
  change1mPct: number | null;
  mean: number | null;
  std: number | null;
  min: number | null;
  max: number | null;
  zScore: number | null;
  percentile: number | null;
}

/** Date-aligns two bar/point series and computes numerator / denominator ratio. */
export function computeRatioSeries(
  numerator: readonly { date: string; close: number }[],
  denominator: readonly { date: string; close: number }[],
): DateValuePoint[] {
  const denMap = new Map<string, number>();
  for (const d of denominator) {
    if (Number.isFinite(d.close) && d.close > 0) denMap.set(d.date, d.close);
  }
  const out: DateValuePoint[] = [];
  for (const n of numerator) {
    const den = denMap.get(n.date);
    if (den === undefined || !Number.isFinite(n.close) || n.close <= 0) continue;
    out.push({ date: n.date, value: n.close / den });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Computes summary stats (mean, sample std, z-score, empirical percentile) over a ratio series. */
export function computeRatioStats(points: readonly DateValuePoint[]): RatioStats {
  const vals = points.map((p) => p.value).filter((v) => Number.isFinite(v));
  const n = vals.length;
  if (n === 0) {
    return { last: null, change1mPct: null, mean: null, std: null, min: null, max: null, zScore: null, percentile: null };
  }
  const last = vals[n - 1]!;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const v of vals) {
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const mean = sum / n;
  let ss = 0;
  for (const v of vals) ss += (v - mean) * (v - mean);
  const std = n > 1 ? Math.sqrt(ss / (n - 1)) : 0;
  const zScore = std > 1e-12 ? (last - mean) / std : 0;
  const belowOrEq = vals.filter((v) => v <= last).length;
  const percentile = (belowOrEq / n) * 100;
  const ref21 = n > 21 ? vals[n - 22]! : vals[0]!;
  const change1mPct = ref21 > 0 ? ((last - ref21) / ref21) * 100 : null;
  return { last, change1mPct, mean, std, min, max, zScore, percentile };
}
