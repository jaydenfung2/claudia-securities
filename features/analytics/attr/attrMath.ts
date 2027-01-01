import type { Bar, FxRate, Quote, Trade } from "@shared/api";
import { mean } from "@shared/math/linalg";
import { effectiveBookedTrades } from "@shared/portfolio/valuation";
import { decomposeHoldingPnl, fixedFxToGbp } from "@features/analytics/pnl/pnlMath";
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

const EPS = 1e-10;

function lastBarAtOrBefore(bars: readonly Bar[] | undefined, date: string): Bar | null {
  if (!bars || bars.length === 0) return null;
  let lo = 0;
  let hi = bars.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((bars[mid]?.date ?? "") <= date) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans >= 0 ? bars[ans]! : null;
}

/**
 * Computes simple total return for a bar series strictly bounded to `[fromDate, toDate]`.
 * Uses the last close strictly before `fromDate` as base (or the first bar in range if none exists).
 */
export function computeDateBoundedReturn(
  bars: readonly Bar[],
  fromDate: string,
  toDate: string,
): number {
  const clean = bars
    .filter((b) => Number.isFinite(b.close) && b.close > 0)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));
  if (clean.length === 0) return 0;
  const lo = fromDate <= toDate ? fromDate : toDate;
  const hi = fromDate <= toDate ? toDate : fromDate;

  let baseBar: Bar | null = null;
  let firstInRange: Bar | null = null;
  let endBar: Bar | null = null;
  for (const b of clean) {
    if (b.date < lo) {
      baseBar = b;
    } else if (b.date <= hi) {
      if (!firstInRange) firstInRange = b;
      endBar = b;
    } else {
      break;
    }
  }
  const startBar = baseBar ?? firstInRange;
  if (!startBar || !endBar || startBar === endBar || startBar.close <= 0) return 0;
  return endBar.close / startBar.close - 1;
}

export interface TradeAwareBrinsonGroupInput {
  trades: readonly Trade[];
  dates: readonly string[];
  anchorPrevDate: string | null;
  posBarsBySecId: Readonly<Record<string, readonly Bar[]>>;
  /** FX history expressed as GBP per 1 foreign unit. */
  fxBarsByCcy: Readonly<Record<string, readonly Bar[]>>;
  liveQuotes?: Readonly<Record<string, Quote>>;
  liveFx?: Readonly<Record<string, FxRate>>;
  isLiveEnd: boolean;
  groupKeyOf: (meta: { symbol: string; exchange: string; currency: string }) => string;
}

/**
 * Builds Brinson portfolio groups `(group, wp, rp)` by replaying effective booked non-cash
 * trades day-by-day across `dates` (open AND closed holdings). Entries are measured strictly
 * from trade date and trade price, exits stop accruing after sale, and shorts keep exact sign.
 */
export function computeTradeAwareBrinsonGroups(
  params: TradeAwareBrinsonGroupInput,
): { group: string; wp: number; rp: number }[] {
  const {
    trades,
    dates,
    anchorPrevDate,
    posBarsBySecId,
    fxBarsByCcy,
    liveQuotes = {},
    liveFx = {},
    isLiveEnd,
    groupKeyOf,
  } = params;

  if (dates.length === 0) return [];
  const windowDates = [...dates].sort();
  const firstWinDate = windowDates[0]!;
  const lastWinDate = windowDates[windowDates.length - 1]!;

  const booked = effectiveBookedTrades(trades).filter(
    (t) => t.exchange.trim().toUpperCase() !== "CASH" && t.tradeDate <= lastWinDate,
  );
  if (booked.length === 0) return [];

  const secMeta = new Map<
    string,
    { securityId: string; symbol: string; exchange: string; currency: string; trades: Trade[] }
  >();
  for (const t of booked) {
    const existing = secMeta.get(t.securityId);
    if (existing) existing.trades.push(t);
    else {
      secMeta.set(t.securityId, {
        securityId: t.securityId,
        symbol: t.symbol.trim().toUpperCase(),
        exchange: t.exchange.trim().toUpperCase(),
        currency: t.currency.trim().toUpperCase(),
        trades: [t],
      });
    }
  }

  const cleanPosBars: Record<string, Bar[]> = {};
  for (const [secId, bars] of Object.entries(posBarsBySecId)) {
    cleanPosBars[secId] = bars
      .filter((b) => Number.isFinite(b.close) && b.close > 0)
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date));
  }
  const cleanFxBars: Record<string, Bar[]> = {};
  for (const [ccy, bars] of Object.entries(fxBarsByCcy)) {
    cleanFxBars[ccy.toUpperCase()] = bars
      .filter((b) => Number.isFinite(b.close) && b.close > 0)
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  const resolveTradeFx = (t: Trade, ccy: string, fallback: number): number => {
    const fixed = fixedFxToGbp(ccy);
    if (fixed !== null) return fixed;
    const tfx = t.fxRate ? Number(t.fxRate) : NaN;
    if (Number.isFinite(tfx) && tfx > 0) return tfx;
    return fallback > 0 ? fallback : 1;
  };

  const fxRateAt = (ccy: string, date: string, isLastDay: boolean): number => {
    const upper = ccy.toUpperCase();
    const fixed = fixedFxToGbp(upper);
    if (fixed !== null) return fixed;
    if (isLastDay && isLiveEnd && liveFx[upper]) {
      const n = Number(liveFx[upper]!.rate);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const bar = lastBarAtOrBefore(cleanFxBars[upper], date);
    if (bar && bar.close > 0) return bar.close;
    const live = isLiveEnd && liveFx[upper] ? Number(liveFx[upper]!.rate) : NaN;
    return Number.isFinite(live) && live > 0 ? live : 1;
  };

  const priceAt = (secId: string, date: string, fallbackPx: number, isLastDay: boolean): number => {
    if (isLastDay && isLiveEnd && liveQuotes[secId]) {
      const n = Number(liveQuotes[secId]!.price);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const bar = lastBarAtOrBefore(cleanPosBars[secId], date);
    if (bar && bar.close > 0) return bar.close;
    return fallbackPx > 0 ? fallbackPx : 1;
  };

  const groupStats = new Map<string, { dailyPnl: Map<string, number>; dailyCap: Map<string, number>; totalCap: number }>();
  const record = (group: string, date: string, pnl: number, cap: number) => {
    let gs = groupStats.get(group);
    if (!gs) {
      gs = { dailyPnl: new Map(), dailyCap: new Map(), totalCap: 0 };
      groupStats.set(group, gs);
    }
    gs.dailyPnl.set(date, (gs.dailyPnl.get(date) ?? 0) + pnl);
    gs.dailyCap.set(date, (gs.dailyCap.get(date) ?? 0) + cap);
    gs.totalCap += cap;
  };

  for (const meta of secMeta.values()) {
    const group = groupKeyOf({
      symbol: meta.symbol,
      exchange: meta.exchange,
      currency: meta.currency,
    });

    let qty = 0;
    let lastTradePx = 0;
    let lastTradeFx = 1;
    for (const t of meta.trades) {
      if (t.tradeDate < firstWinDate) {
        const dq = (t.side === "buy" || t.side === "cover" ? 1 : -1) * (Number(t.quantity) || 0);
        qty += dq;
        lastTradePx = Number(t.price) || lastTradePx;
        lastTradeFx = resolveTradeFx(t, meta.currency, lastTradeFx);
      }
    }
    if (Math.abs(qty) <= EPS) qty = 0;

    let prevDate = anchorPrevDate;
    for (let i = 0; i < windowDates.length; i++) {
      const d = windowDates[i]!;
      const isLastDay = i === windowDates.length - 1;
      const dayTrades = meta.trades.filter((t) =>
        prevDate === null ? t.tradeDate === d : t.tradeDate > prevDate && t.tradeDate <= d,
      );

      if (Math.abs(qty) <= EPS && dayTrades.length === 0) {
        prevDate = d;
        continue;
      }

      const pPrev = prevDate
        ? priceAt(meta.securityId, prevDate, lastTradePx, false)
        : (lastTradePx || priceAt(meta.securityId, d, 0, isLastDay));
      const fxPrev = prevDate ? fxRateAt(meta.currency, prevDate, false) : lastTradeFx;
      const pCur = priceAt(meta.securityId, d, pPrev, isLastDay);
      const fxCur = fxRateAt(meta.currency, d, isLastDay);

      const startCapGbp = Math.abs(qty) * pPrev * fxPrev;
      let qCarry = qty;
      let dayPnl = 0;
      let openedCapGbp = 0;

      for (const t of dayTrades) {
        const tQty = Number(t.quantity) || 0;
        const dq = (t.side === "buy" || t.side === "cover" ? 1 : -1) * tQty;
        const pTr = Number(t.price) || pCur;
        const fxTr = resolveTradeFx(t, meta.currency, fxCur);
        lastTradePx = pTr;
        lastTradeFx = fxTr;

        const openSign = Math.abs(qCarry) <= EPS ? 0 : qCarry > 0 ? 1 : -1;
        const deltaSign = dq > 0 ? 1 : -1;

        if (openSign !== 0 && openSign !== deltaSign) {
          const closing = Math.min(Math.abs(dq), Math.abs(qCarry));
          const signedClosed = openSign * closing;
          dayPnl += decomposeHoldingPnl(signedClosed, pPrev, pTr, fxPrev, fxTr).totalPnlGbp;
          qCarry -= signedClosed;

          const rem = Math.abs(dq) - closing;
          if (rem > EPS) {
            openedCapGbp += rem * pTr * fxTr;
            dayPnl += decomposeHoldingPnl(deltaSign * rem, pTr, pCur, fxTr, fxCur).totalPnlGbp;
          }
        } else {
          openedCapGbp += Math.abs(dq) * pTr * fxTr;
          dayPnl += decomposeHoldingPnl(dq, pTr, pCur, fxTr, fxCur).totalPnlGbp;
        }

        qty += dq;
        if (Math.abs(qty) <= EPS) qty = 0;
      }

      if (Math.abs(qCarry) > EPS) {
        dayPnl += decomposeHoldingPnl(qCarry, pPrev, pCur, fxPrev, fxCur).totalPnlGbp;
      }

      const dayCap = startCapGbp + openedCapGbp;
      if (dayCap > EPS) {
        record(group, d, dayPnl, dayCap);
      }

      prevDate = d;
    }
  }

  let sumCap = 0;
  for (const gs of groupStats.values()) sumCap += gs.totalCap;
  if (sumCap <= EPS) return [];

  const out: { group: string; wp: number; rp: number }[] = [];
  for (const [group, gs] of groupStats.entries()) {
    if (gs.totalCap <= EPS) continue;
    const dailyRets: number[] = [];
    for (const d of windowDates) {
      const cap = gs.dailyCap.get(d) ?? 0;
      if (cap > EPS) {
        dailyRets.push((gs.dailyPnl.get(d) ?? 0) / cap);
      }
    }
    out.push({
      group,
      wp: gs.totalCap / sumCap,
      rp: computeTwr(dailyRets),
    });
  }
  return out;
}
