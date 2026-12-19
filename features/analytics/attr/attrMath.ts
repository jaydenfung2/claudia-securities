import type {
  BrinsonInput,
  BrinsonResult,
  BrinsonRow,
  CurvePoint,
  MonthlyReturnRow,
  PerfSummary,
  RollingMetricPoint,
} from "./types";

const DAY_MS = 86_400_000;
const TRADING_DAYS_PER_YEAR = 252;
const CALENDAR_DAYS_PER_YEAR = 365;

function parseDayMs(date: string): number {
  const iso = date.length >= 10 ? `${date.slice(0, 10)}T00:00:00Z` : date;
  return Date.parse(iso);
}

function sortCurve(curve: readonly CurvePoint[]): CurvePoint[] {
  return [...curve]
    .filter((p) => Number.isFinite(p.value) && Number.isFinite(parseDayMs(p.date)))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function sampleStd(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  let sumSq = 0;
  for (const v of values) {
    const d = v - m;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / (values.length - 1));
}

function dailyReturns(sorted: readonly CurvePoint[]): { date: string; ret: number }[] {
  const out: { date: string; ret: number }[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!.value;
    const curr = sorted[i]!.value;
    if (prev > 0 && Number.isFinite(curr)) {
      out.push({ date: sorted[i]!.date, ret: curr / prev - 1 });
    }
  }
  return out;
}

/**
 * Chain-linked time-weighted return as a decimal ratio (e.g. 0.12 for +12%).
 * Returns 0 when given no finite period returns.
 */
export function computeTwr(periodReturns: readonly number[]): number {
  let growth = 1;
  let seen = false;
  for (const r of periodReturns) {
    if (!Number.isFinite(r)) continue;
    growth *= 1 + r;
    seen = true;
  }
  return seen ? growth - 1 : 0;
}

/**
 * Money-weighted annualized return (XIRR) via Newton-Raphson with bisection fallback.
 * Returns a decimal ratio (e.g. 0.15 for +15% p.a.), or null if no root exists.
 */
export function computeXirr(cashflows: readonly { date: string; amount: number }[]): number | null {
  const valid = cashflows
    .map((cf) => ({ time: parseDayMs(cf.date), amount: cf.amount }))
    .filter((cf) => Number.isFinite(cf.time) && Number.isFinite(cf.amount) && cf.amount !== 0)
    .sort((a, b) => a.time - b.time);

  if (valid.length < 2) return null;
  const hasPos = valid.some((c) => c.amount > 0);
  const hasNeg = valid.some((c) => c.amount < 0);
  if (!hasPos || !hasNeg) return null;

  const t0 = valid[0]!.time;
  const span = valid[valid.length - 1]!.time - t0;
  if (span <= 0) return null;

  const years = valid.map((c) => (c.time - t0) / (CALENDAR_DAYS_PER_YEAR * DAY_MS));

  const npv = (rate: number): number => {
    const base = 1 + rate;
    if (base <= 0) return Number.NaN;
    let sum = 0;
    for (let i = 0; i < valid.length; i++) {
      sum += valid[i]!.amount / base ** years[i]!;
    }
    return sum;
  };

  const dNpv = (rate: number): number => {
    const base = 1 + rate;
    if (base <= 0) return Number.NaN;
    let sum = 0;
    for (let i = 0; i < valid.length; i++) {
      const y = years[i]!;
      sum += (-y * valid[i]!.amount) / base ** (y + 1);
    }
    return sum;
  };

  // Newton-Raphson pass
  let rate = 0.1;
  for (let iter = 0; iter < 100; iter++) {
    const f = npv(rate);
    if (!Number.isFinite(f)) break;
    if (Math.abs(f) < 1e-8) return rate;
    const df = dNpv(rate);
    if (!Number.isFinite(df) || Math.abs(df) < 1e-12) break;
    const next = rate - f / df;
    if (!Number.isFinite(next) || next <= -0.999999 || next > 1e6) break;
    if (Math.abs(next - rate) < 1e-10 && Math.abs(npv(next)) < 1e-6) return next;
    rate = next;
  }

  // Bisection fallback across expanding brackets
  const grid = [-0.9999, -0.99, -0.9, -0.75, -0.5, -0.25, -0.1, 0, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100];
  let lo: number | null = null;
  let hi: number | null = null;
  let fLo = Number.NaN;

  for (let i = 0; i < grid.length - 1; i++) {
    const a = grid[i]!;
    const b = grid[i + 1]!;
    const fa = npv(a);
    const fb = npv(b);
    if (!Number.isFinite(fa) || !Number.isFinite(fb)) continue;
    if (Math.abs(fa) < 1e-8) return a;
    if (Math.abs(fb) < 1e-8) return b;
    if ((fa < 0 && fb > 0) || (fa > 0 && fb < 0)) {
      lo = a;
      hi = b;
      fLo = fa;
      break;
    }
  }

  if (lo === null || hi === null) return null;
  let low: number = lo;
  let high: number = hi;

  for (let iter = 0; iter < 200; iter++) {
    const mid = (low + high) / 2;
    const fMid = npv(mid);
    if (!Number.isFinite(fMid)) return null;
    if (Math.abs(fMid) < 1e-9 || Math.abs(high - low) < 1e-10) return mid;
    if ((fLo < 0 && fMid < 0) || (fLo > 0 && fMid > 0)) {
      low = mid;
      fLo = fMid;
    } else {
      high = mid;
    }
  }
  return (low + high) / 2;
}

/**
 * Underwater drawdown series in percent (0 at peak, negative below peak)
 * plus maxDrawdownPct (the worst/most negative drawdown observed).
 */
export function computeDrawdownSeries(curve: readonly CurvePoint[]): {
  series: CurvePoint[];
  maxDrawdownPct: number;
} {
  const sorted = sortCurve(curve);
  if (sorted.length === 0) return { series: [], maxDrawdownPct: 0 };

  let peak = sorted[0]!.value;
  let maxDd = 0;
  const series: CurvePoint[] = [];

  for (const pt of sorted) {
    if (pt.value > peak) peak = pt.value;
    const ddPct = peak > 0 ? ((pt.value - peak) / peak) * 100 : 0;
    if (ddPct < maxDd) maxDd = ddPct;
    series.push({ date: pt.date, value: ddPct });
  }
  return { series, maxDrawdownPct: maxDd };
}

/**
 * Portfolio performance summary statistics from a value curve.
 * `riskFreeAnnual` is a decimal ratio (e.g. 0.04 for 4% p.a.).
 */
export function computePerfStats(curve: readonly CurvePoint[], riskFreeAnnual = 0): PerfSummary {
  const sorted = sortCurve(curve);
  if (sorted.length === 0) {
    return {
      startDate: null,
      endDate: null,
      observations: 0,
      totalReturnPct: 0,
      annualizedReturnPct: null,
      annualizedVolPct: null,
      sharpe: null,
      sortino: null,
      maxDrawdownPct: 0,
      winRatePct: null,
      profitFactor: null,
    };
  }

  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const totalReturnPct = first.value > 0 ? (last.value / first.value - 1) * 100 : 0;
  const calDays = (parseDayMs(last.date) - parseDayMs(first.date)) / DAY_MS;
  const annualizedReturnPct =
    calDays > 0 && first.value > 0 && last.value > 0
      ? ((last.value / first.value) ** (CALENDAR_DAYS_PER_YEAR / calDays) - 1) * 100
      : null;

  const { maxDrawdownPct } = computeDrawdownSeries(sorted);
  const rets = dailyReturns(sorted).map((r) => r.ret);

  if (rets.length === 0) {
    return {
      startDate: first.date,
      endDate: last.date,
      observations: sorted.length,
      totalReturnPct,
      annualizedReturnPct,
      annualizedVolPct: null,
      sharpe: null,
      sortino: null,
      maxDrawdownPct,
      winRatePct: null,
      profitFactor: null,
    };
  }

  const dailyRf = riskFreeAnnual / TRADING_DAYS_PER_YEAR;
  const excess = rets.map((r) => r - dailyRf);
  const std = sampleStd(rets);
  const annualizedVolPct = rets.length >= 2 ? std * Math.sqrt(TRADING_DAYS_PER_YEAR) * 100 : null;
  const meanExcess = mean(excess);
  const sharpe = rets.length >= 2 && std > 0 ? (meanExcess / std) * Math.sqrt(TRADING_DAYS_PER_YEAR) : null;

  let downsideSumSq = 0;
  for (const e of excess) {
    if (e < 0) downsideSumSq += e * e;
  }
  const downsideDev = Math.sqrt(downsideSumSq / rets.length);
  const sortino =
    rets.length >= 2 && downsideDev > 0 ? (meanExcess / downsideDev) * Math.sqrt(TRADING_DAYS_PER_YEAR) : null;

  let wins = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  for (const r of rets) {
    if (r > 0) {
      wins++;
      grossProfit += r;
    } else if (r < 0) {
      grossLoss += Math.abs(r);
    }
  }
  const winRatePct = (wins / rets.length) * 100;
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Number.POSITIVE_INFINITY : null;

  return {
    startDate: first.date,
    endDate: last.date,
    observations: sorted.length,
    totalReturnPct,
    annualizedReturnPct,
    annualizedVolPct,
    sharpe,
    sortino,
    maxDrawdownPct,
    winRatePct,
    profitFactor,
  };
}

/**
 * Computes a year-by-month return matrix (values in percent) from a value curve.
 * Each month's return uses the prior month's closing value as its base.
 */
export function computeMonthlyReturns(curve: readonly CurvePoint[]): MonthlyReturnRow[] {
  const sorted = sortCurve(curve);
  if (sorted.length === 0) return [];

  const monthFirst = new Map<string, number>();
  const monthLast = new Map<string, number>();
  const years = new Set<number>();

  for (const pt of sorted) {
    const year = Number(pt.date.slice(0, 4));
    const month = Number(pt.date.slice(5, 7)) - 1;
    if (!Number.isFinite(year) || month < 0 || month > 11) continue;
    years.add(year);
    const key = `${year}-${String(month).padStart(2, "0")}`;
    if (!monthFirst.has(key)) monthFirst.set(key, pt.value);
    monthLast.set(key, pt.value);
  }

  const orderedKeys = [...monthLast.keys()].sort();
  const returnsByKey = new Map<string, number>();
  let prevClose: number | null = null;

  for (const key of orderedKeys) {
    const endVal = monthLast.get(key)!;
    const base = prevClose !== null && prevClose > 0 ? prevClose : monthFirst.get(key)!;
    if (base > 0) {
      returnsByKey.set(key, endVal / base - 1);
    }
    prevClose = endVal;
  }

  return [...years]
    .sort((a, b) => a - b)
    .map((year) => {
      const months: (number | null)[] = [];
      const ytdParts: number[] = [];
      for (let m = 0; m < 12; m++) {
        const key = `${year}-${String(m).padStart(2, "0")}`;
        const r = returnsByKey.get(key);
        if (r === undefined) {
          months.push(null);
        } else {
          months.push(r * 100);
          ytdParts.push(r);
        }
      }
      return {
        year,
        months,
        ytdPct: ytdParts.length > 0 ? computeTwr(ytdParts) * 100 : null,
      };
    });
}

/**
 * Brinson-Hood-Beebower attribution decomposition:
 *   allocation  = (wp - wb) * (rb - totalBenchmarkReturn)
 *   selection   = wb * (rp - rb)
 *   interaction = (wp - wb) * (rp - rb)
 * When sum(wp) === sum(wb), totalEffect equals activeReturn (rp_tot - rb_tot).
 */
export function computeBrinson(groups: readonly BrinsonInput[]): BrinsonResult {
  if (groups.length === 0) {
    return {
      rows: [],
      totalPortfolioWeight: 0,
      totalBenchmarkWeight: 0,
      totalPortfolioReturn: 0,
      totalBenchmarkReturn: 0,
      activeReturn: 0,
      totalAllocation: 0,
      totalSelection: 0,
      totalInteraction: 0,
      totalEffect: 0,
    };
  }

  let totalPortfolioWeight = 0;
  let totalBenchmarkWeight = 0;
  let totalPortfolioReturn = 0;
  let totalBenchmarkReturn = 0;

  for (const g of groups) {
    totalPortfolioWeight += g.wp;
    totalBenchmarkWeight += g.wb;
    totalPortfolioReturn += g.wp * g.rp;
    totalBenchmarkReturn += g.wb * g.rb;
  }

  let totalAllocation = 0;
  let totalSelection = 0;
  let totalInteraction = 0;

  const rows: BrinsonRow[] = groups.map((g) => {
    const activeWeight = g.wp - g.wb;
    const allocation = activeWeight * (g.rb - totalBenchmarkReturn);
    const selection = g.wb * (g.rp - g.rb);
    const interaction = activeWeight * (g.rp - g.rb);
    const totalEffect = allocation + selection + interaction;

    totalAllocation += allocation;
    totalSelection += selection;
    totalInteraction += interaction;

    return {
      group: g.group,
      wp: g.wp,
      wb: g.wb,
      rp: g.rp,
      rb: g.rb,
      activeWeight,
      allocation,
      selection,
      interaction,
      totalEffect,
    };
  });

  const activeReturn = totalPortfolioReturn - totalBenchmarkReturn;
  const totalEffect = totalAllocation + totalSelection + totalInteraction;

  return {
    rows,
    totalPortfolioWeight,
    totalBenchmarkWeight,
    totalPortfolioReturn,
    totalBenchmarkReturn,
    activeReturn,
    totalAllocation,
    totalSelection,
    totalInteraction,
    totalEffect,
  };
}

/**
 * Rolling annualized volatility (percent) and Sharpe ratio over a trailing return window.
 */
export function computeRollingMetrics(curve: readonly CurvePoint[], windowDays: number): RollingMetricPoint[] {
  const w = Math.floor(windowDays);
  if (w < 2) return [];
  const sorted = sortCurve(curve);
  const rets = dailyReturns(sorted);
  if (rets.length < w) return [];

  const out: RollingMetricPoint[] = [];
  for (let i = w - 1; i < rets.length; i++) {
    const slice = rets.slice(i - w + 1, i + 1).map((r) => r.ret);
    const std = sampleStd(slice);
    const volPct = std * Math.sqrt(TRADING_DAYS_PER_YEAR) * 100;
    const sharpe = std > 0 ? (mean(slice) / std) * Math.sqrt(TRADING_DAYS_PER_YEAR) : 0;
    out.push({ date: rets[i]!.date, volPct, sharpe });
  }
  return out;
}
