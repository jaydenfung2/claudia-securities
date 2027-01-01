import type { Bar, Trade } from "@shared/api";
import { formatPct, formatTimestamp } from "@shared/format";
import { effectiveBookedTrades, type PortfolioValuation, type ValuatedPosition } from "@shared/portfolio/valuation";
import { themes } from "@shared/theme/themes";
import {
  decomposeHoldingPnl,
  fixedFxToGbp,
  gbpPerUnitFromPair,
  resolveBaselineBar,
  resolveTradeAdjustedBaseline,
} from "@features/analytics/pnl/pnlMath";
import {
  computeFactorModel,
  MARKET_PROXIES,
  type MarketProxy,
} from "@features/analytics/risk/factorMath";
import type { DailyClosePoint, RiskPositionInput } from "@features/analytics/risk/types";
import {
  REPORT_PERIODS,
  type CommentaryNote,
  type CurvePoint,
  type ExposureBucket,
  type HoldingPeriodMove,
  type HoldingSummary,
  type MonthlyReturnYear,
  type ReportPeriod,
  type TearsheetData,
  type TearsheetFactors,
  type TearsheetIndustryBeta,
  type TearsheetMetrics,
  type WeeklyActivitySummary,
  type WeeklyInvestorReportData,
  type WeeklyPnlSummary,
  type WeeklyTradeRow,
} from "./types";

const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const Z_95 = 1.6448536269514722;
const Z_99 = 2.3263478740408408;
const SQRT_10 = Math.sqrt(10);

export function parseReportPeriod(raw: string | undefined): ReportPeriod {
  const upper = (raw ?? "YTD").trim().toUpperCase();
  if (REPORT_PERIODS.includes(upper as ReportPeriod)) return upper as ReportPeriod;
  return "YTD";
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeMdCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/[\r\n]+/g, " ");
}

function periodStartDate(period: ReportPeriod, anchorDate: string): string | null {
  if (period === "ALL") return null;
  if (period === "1W") {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(anchorDate);
    if (!m) return null;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    d.setUTCDate(d.getUTCDate() - 7);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  }
  const year = anchorDate.slice(0, 4);
  const month = Number(anchorDate.slice(5, 7));
  if (!/^\d{4}$/.test(year) || !Number.isFinite(month) || month < 1 || month > 12) return null;
  if (period === "MTD") {
    return `${year}-${String(month).padStart(2, "0")}-01`;
  }
  if (period === "QTD") {
    const qStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
    return `${year}-${String(qStartMonth).padStart(2, "0")}-01`;
  }
  return `${year}-01-01`;
}

/**
 * Slices a daily curve to the requested reporting period, keeping the last observation
 * prior to the period start as the base point when available so period returns reflect
 * true start-to-end performance.
 */
export function sliceCurveByPeriod(
  rawCurve: readonly CurvePoint[],
  period: ReportPeriod,
  asOfDate?: string,
  customFrom?: string,
): CurvePoint[] {
  const sorted = [...rawCurve].sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) return [];
  if (period === "ALL") return sorted;

  const lastDate = sorted[sorted.length - 1]!.date;
  if (period === "CUSTOM") {
    const safeTo = asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ? asOfDate : lastDate;
    const safeFrom = customFrom && /^\d{4}-\d{2}-\d{2}$/.test(customFrom) ? customFrom : sorted[0]!.date;
    const lo = safeFrom <= safeTo ? safeFrom : safeTo;
    const hi = safeFrom <= safeTo ? safeTo : safeFrom;
    let prior: CurvePoint | null = null;
    const inside: CurvePoint[] = [];
    for (const pt of sorted) {
      if (pt.date < lo) prior = pt;
      else if (pt.date <= hi) inside.push(pt);
    }
    if (inside.length === 0) return prior ? [prior] : sorted.slice(-1);
    return prior ? [prior, ...inside] : inside;
  }

  const anchor = asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ? asOfDate : lastDate;
  const cutoff = periodStartDate(period, anchor);
  if (!cutoff) return sorted;

  let prior: CurvePoint | null = null;
  const inside: CurvePoint[] = [];
  for (const pt of sorted) {
    if (pt.date < cutoff) {
      prior = pt;
    } else if (pt.date <= anchor) {
      inside.push(pt);
    }
  }
  if (inside.length === 0) return prior ? [prior] : sorted.slice(-1);
  return prior ? [prior, ...inside] : inside;
}

/**
 * Computes a year × month compounding return matrix (%) from a daily NAV curve.
 * Each month compounds against the prior month's ending NAV (or the first available
 * NAV in the very first month of the series).
 */
export function buildMonthlyReturnMatrix(rawCurve: readonly CurvePoint[]): MonthlyReturnYear[] {
  const sorted = [...rawCurve]
    .filter((p) => Number.isFinite(p.nav) && p.nav > 0 && /^\d{4}-\d{2}-\d{2}$/.test(p.date))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) return [];

  // Record last NAV of each YYYY-MM and the first NAV of the entire series.
  const monthEnds = new Map<string, number>();
  for (const pt of sorted) {
    monthEnds.set(pt.date.slice(0, 7), pt.nav);
  }

  const orderedMonths = [...monthEnds.keys()].sort();
  const byYear = new Map<number, (number | null)[]>();

  let prevEndNav: number | null = null;
  for (let i = 0; i < orderedMonths.length; i++) {
    const ym = orderedMonths[i]!;
    const endNav = monthEnds.get(ym)!;
    const year = Number(ym.slice(0, 4));
    const monthIdx = Number(ym.slice(5, 7)) - 1;
    if (!byYear.has(year)) byYear.set(year, Array<number | null>(12).fill(null));

    const startNav = prevEndNav ?? sorted.find((p) => p.date.slice(0, 7) === ym)?.nav ?? endNav;
    const retPct = startNav > 0 ? ((endNav - startNav) / startNav) * 100 : null;
    if (monthIdx >= 0 && monthIdx < 12) {
      byYear.get(year)![monthIdx] = retPct;
    }
    prevEndNav = endNav;
  }

  return [...byYear.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([year, months]) => {
      let factor = 1;
      let count = 0;
      for (const m of months) {
        if (m !== null && Number.isFinite(m)) {
          factor *= 1 + m / 100;
          count += 1;
        }
      }
      return {
        year,
        months,
        ytdPct: count > 0 ? (factor - 1) * 100 : null,
      };
    });
}

/**
 * Computes 10-day VaR as positive loss percentages (e.g. 4.25 = 4.25% 10D VaR).
 * Uses historical 1D percentile loss scaled by sqrt(10) when >= 20 observations,
 * and parametric z * sigma * sqrt(10) fallback when 2..19 observations.
 */
export function computeVar10d(dailyReturns: readonly number[]): {
  var10d95Pct: number | null;
  var10d99Pct: number | null;
} {
  const clean = dailyReturns.filter((r) => Number.isFinite(r));
  if (clean.length < 2) {
    return { var10d95Pct: null, var10d99Pct: null };
  }
  if (clean.length >= 20) {
    const sorted = [...clean].sort((a, b) => a - b);
    const quantile = (p: number) => {
      const idx = p * (sorted.length - 1);
      const lo = Math.floor(idx);
      const hi = Math.ceil(idx);
      const w = idx - lo;
      return sorted[lo]! * (1 - w) + sorted[hi]! * w;
    };
    const v1d95 = Math.max(0, -quantile(0.05));
    const v1d99 = Math.max(0, -quantile(0.01));
    return {
      var10d95Pct: v1d95 * SQRT_10 * 100,
      var10d99Pct: v1d99 * SQRT_10 * 100,
    };
  }
  const mean = clean.reduce((a, b) => a + b, 0) / clean.length;
  const variance = clean.reduce((acc, r) => acc + (r - mean) * (r - mean), 0) / (clean.length - 1);
  const std = Math.sqrt(Math.max(0, variance));
  return {
    var10d95Pct: Z_95 * std * SQRT_10 * 100,
    var10d99Pct: Z_99 * std * SQRT_10 * 100,
  };
}

export function computeCurveRiskStats(curve: readonly CurvePoint[]): {
  periodReturnPct: number | null;
  benchmarkReturnPct: number | null;
  activeReturnPct: number | null;
  annualisedVolPct: number | null;
  sharpe: number | null;
  alphaAnnPct: number | null;
  maxDrawdownPct: number | null;
  var10d95Pct: number | null;
  var10d99Pct: number | null;
} {
  const valid = curve.filter((p) => Number.isFinite(p.nav) && p.nav > 0);
  if (valid.length < 2) {
    return {
      periodReturnPct: null,
      benchmarkReturnPct: null,
      activeReturnPct: null,
      annualisedVolPct: null,
      sharpe: null,
      alphaAnnPct: null,
      maxDrawdownPct: null,
      var10d95Pct: null,
      var10d99Pct: null,
    };
  }

  const first = valid[0]!;
  const last = valid[valid.length - 1]!;
  const periodReturnPct = ((last.nav - first.nav) / first.nav) * 100;

  const benchPoints = valid.filter((p) => p.benchmark !== null && p.benchmark !== undefined && Number.isFinite(p.benchmark) && p.benchmark > 0);
  const benchmarkReturnPct =
    benchPoints.length >= 2
      ? (((benchPoints[benchPoints.length - 1]!.benchmark ?? 0) - (benchPoints[0]!.benchmark ?? 1)) /
          (benchPoints[0]!.benchmark ?? 1)) *
        100
      : null;

  const activeReturnPct = benchmarkReturnPct !== null ? periodReturnPct - benchmarkReturnPct : null;

  const dailyReturns: number[] = [];
  const pAligned: number[] = [];
  const bAligned: number[] = [];
  let peak = valid[0]!.nav;
  let maxDd = 0;
  for (let i = 1; i < valid.length; i++) {
    const prevPt = valid[i - 1]!;
    const curPt = valid[i]!;
    const prev = prevPt.nav;
    const cur = curPt.nav;
    if (prev > 0) {
      const rp = (cur - prev) / prev;
      dailyReturns.push(rp);
      if (
        prevPt.benchmark !== null &&
        prevPt.benchmark !== undefined &&
        curPt.benchmark !== null &&
        curPt.benchmark !== undefined &&
        prevPt.benchmark > 0 &&
        curPt.benchmark > 0
      ) {
        pAligned.push(rp);
        bAligned.push((curPt.benchmark - prevPt.benchmark) / prevPt.benchmark);
      }
    }
    if (cur > peak) peak = cur;
    if (peak > 0) {
      const dd = ((cur - peak) / peak) * 100;
      if (dd < maxDd) maxDd = dd;
    }
  }

  const dailyRf = 0.04 / 252;
  let annualisedVolPct: number | null = null;
  let sharpe: number | null = null;
  if (dailyReturns.length >= 2) {
    const mean = dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length;
    const variance =
      dailyReturns.reduce((acc, r) => acc + (r - mean) * (r - mean), 0) / (dailyReturns.length - 1);
    const std = Math.sqrt(Math.max(0, variance));
    annualisedVolPct = std * Math.sqrt(252) * 100;
    sharpe = std > 1e-12 ? ((mean - dailyRf) / std) * Math.sqrt(252) : null;
  }

  let alphaAnnPct: number | null = null;
  if (pAligned.length >= 3) {
    const mp = pAligned.reduce((a, b) => a + b, 0) / pAligned.length;
    const mb = bAligned.reduce((a, b) => a + b, 0) / bAligned.length;
    let cov = 0;
    let bVar = 0;
    for (let i = 0; i < pAligned.length; i++) {
      const dp = pAligned[i]! - mp;
      const db = bAligned[i]! - mb;
      cov += dp * db;
      bVar += db * db;
    }
    if (bVar > 1e-14) {
      const beta = cov / bVar;
      alphaAnnPct = (mp - dailyRf - beta * (mb - dailyRf)) * 252 * 100;
    }
  }

  const { var10d95Pct, var10d99Pct } = computeVar10d(dailyReturns);

  return {
    periodReturnPct,
    benchmarkReturnPct,
    activeReturnPct,
    annualisedVolPct,
    sharpe,
    alphaAnnPct,
    maxDrawdownPct: maxDd,
    var10d95Pct,
    var10d99Pct,
  };
}

/**
 * Computes condensed per-holding period moves & GBP P&L decomposition over the tearsheet period,
 * reusing resolveBaselineBar and decomposeHoldingPnl from features/analytics/pnl/pnlMath.
 */
export function computeHoldingPeriodMoves(params: {
  positions: readonly ValuatedPosition[];
  navGbp: number;
  period: ReportPeriod;
  refDateIso: string;
  fromDateIso?: string;
  posBarsBySecId: Readonly<Record<string, readonly Bar[]>>;
  fxBarsByCcy?: Readonly<Record<string, { pair: string; bars: readonly Bar[] }>>;
  trades?: readonly Trade[];
}): HoldingPeriodMove[] {
  const { positions, navGbp, period, refDateIso, fromDateIso, posBarsBySecId, fxBarsByCcy = {}, trades } = params;
  const rows: HoldingPeriodMove[] = [];

  const resolveCustomWindow = (bars: readonly Bar[]) => {
    const clean = bars
      .filter((b) => Number.isFinite(b.close) && b.close > 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    if (clean.length === 0) return { startBar: null as Bar | null, endBar: null as Bar | null };
    let endBar: Bar | null = null;
    let startBar: Bar | null = null;
    for (const b of clean) {
      if (b.date <= refDateIso) endBar = b;
      if (fromDateIso && b.date < fromDateIso) startBar = b;
    }
    if (!startBar) startBar = clean.find((b) => !fromDateIso || b.date >= fromDateIso) ?? clean[0]!;
    return { startBar, endBar: endBar ?? clean[clean.length - 1]! };
  };

  const tradesBySecId = new Map<string, Trade[]>();
  if (trades && trades.length > 0) {
    for (const t of effectiveBookedTrades(trades)) {
      if (t.exchange.trim().toUpperCase() === "CASH") continue;
      const list = tradesBySecId.get(t.securityId);
      if (list) list.push(t);
      else tradesBySecId.set(t.securityId, [t]);
    }
  }

  for (const p of positions) {
    if (p.isCash || p.side === "FLAT" || !Number.isFinite(p.quantity) || p.quantity === 0) continue;
    const bars = posBarsBySecId[p.securityId] ?? [];
    const cleanBars = bars
      .filter((b) => Number.isFinite(b.close) && b.close > 0)
      .sort((a, b) => a.date.localeCompare(b.date));

    let startPrice: number | null = null;
    let baseStartDate: string | null = null;
    let endPrice: number | null =
      p.livePriceLocal !== null && Number.isFinite(p.livePriceLocal) && p.livePriceLocal > 0
        ? p.livePriceLocal
        : null;

    if (cleanBars.length > 0) {
      if (fromDateIso) {
        const res = resolveCustomWindow(cleanBars);
        startPrice = res.startBar?.close ?? cleanBars[0]!.close;
        baseStartDate = res.startBar?.date ?? null;
        if (endPrice === null) endPrice = res.endBar?.close ?? cleanBars[cleanBars.length - 1]!.close;
      } else if (period === "ALL") {
        startPrice = cleanBars[0]!.close;
        baseStartDate = cleanBars[0]!.date;
        if (endPrice === null) endPrice = cleanBars[cleanBars.length - 1]!.close;
      } else {
        const res = resolveBaselineBar(cleanBars, period, refDateIso);
        startPrice = res.startBar?.close ?? cleanBars[0]!.close;
        baseStartDate = res.startBar?.date ?? null;
        if (endPrice === null) endPrice = res.endBar?.close ?? cleanBars[cleanBars.length - 1]!.close;
      }
    }

    if (startPrice === null || endPrice === null || !(startPrice > 0) || !(endPrice > 0)) continue;

    const ccy = p.currency.trim().toUpperCase();
    const fixedFx = fixedFxToGbp(ccy);
    let fx0 = fixedFx ?? p.liveFxToGbp ?? 1;
    let fx1 = fixedFx ?? p.liveFxToGbp ?? 1;

    if (fixedFx === null) {
      const fxEntry = fxBarsByCcy[ccy];
      if (fxEntry && fxEntry.bars.length > 0) {
        const cleanFx = fxEntry.bars
          .filter((b) => Number.isFinite(b.close) && b.close > 0)
          .sort((a, b) => a.date.localeCompare(b.date));
        if (fromDateIso) {
          const fxBase = resolveCustomWindow(cleanFx);
          if (fxBase.startBar) {
            const r0 = gbpPerUnitFromPair(fxEntry.pair, fxBase.startBar.close);
            if (r0 !== null) fx0 = r0;
          }
          if (fxBase.endBar && !(p.liveFxToGbp && p.liveFxToGbp > 0)) {
            const r1 = gbpPerUnitFromPair(fxEntry.pair, fxBase.endBar.close);
            if (r1 !== null) fx1 = r1;
          }
        } else if (period === "ALL") {
          const r0 = gbpPerUnitFromPair(fxEntry.pair, cleanFx[0]!.close);
          const r1 = gbpPerUnitFromPair(fxEntry.pair, cleanFx[cleanFx.length - 1]!.close);
          if (r0 !== null) fx0 = r0;
          if (r1 !== null && !(p.liveFxToGbp && p.liveFxToGbp > 0)) fx1 = r1;
        } else {
          const fxBase = resolveBaselineBar(cleanFx, period, refDateIso);
          if (fxBase.startBar) {
            const r0 = gbpPerUnitFromPair(fxEntry.pair, fxBase.startBar.close);
            if (r0 !== null) fx0 = r0;
          }
          if (fxBase.endBar && !(p.liveFxToGbp && p.liveFxToGbp > 0)) {
            const r1 = gbpPerUnitFromPair(fxEntry.pair, fxBase.endBar.close);
            if (r1 !== null) fx1 = r1;
          }
        }
      }
    }

    let extraLocal = 0;
    let extraFx = 0;
    let extraCross = 0;
    const secTrades = tradesBySecId.get(p.securityId);
    if (secTrades && secTrades.length > 0) {
      const adj = resolveTradeAdjustedBaseline({
        trades: secTrades,
        currency: ccy,
        baselineDate: fromDateIso ? baseStartDate : period === "ALL" ? null : baseStartDate,
        windowStartIso: fromDateIso ?? (periodStartDate(period, refDateIso) ?? ""),
        windowP0: startPrice,
        windowFx0: fx0,
      });
      startPrice = adj.effectiveP0;
      fx0 = adj.effectiveFx0;
      extraLocal = adj.intraWindowLocalPnlGbp;
      extraFx = adj.intraWindowFxPnlGbp;
      extraCross = adj.intraWindowCrossPnlGbp;
    }

    if (!(startPrice > 0) || !(fx0 > 0) || !(fx1 > 0)) continue;
    const d = decomposeHoldingPnl(p.quantity, startPrice, endPrice, fx0, fx1);
    const localPnlGbp = d.localPnlGbp + extraLocal;
    const fxPnlGbp = d.fxPnlGbp + extraFx;
    const periodPnlGbp = d.totalPnlGbp + extraLocal + extraFx + extraCross;
    const contribBps = Math.abs(navGbp) > 1e-9 ? (periodPnlGbp / navGbp) * 10_000 : null;

    rows.push({
      symbol: p.symbol,
      name: p.name,
      currency: ccy,
      side: p.side === "SHORT" ? "SHORT" : "LONG",
      weightNavPct: p.weightNavPct,
      startPrice,
      endPrice,
      periodMovePct: d.localReturnPct,
      localPnlGbp,
      fxPnlGbp,
      periodPnlGbp,
      contribBps,
    });
  }

  return rows.sort((a, b) => Math.abs(b.periodPnlGbp) - Math.abs(a.periodPnlGbp) || a.symbol.localeCompare(b.symbol));
}

/**
 * Computes portfolio multi-factor exposures using the read-only orthogonalised factor model
 * from features/analytics/risk/factorMath.ts.
 */
export function buildTearsheetFactors(params: {
  positions: readonly ValuatedPosition[];
  sectorBySymbol: Readonly<Record<string, string | undefined>>;
  posBarsBySecId: Readonly<Record<string, readonly Bar[]>>;
  factorBarsBySymbol: Readonly<Record<string, readonly Bar[]>>;
  navGbp: number;
  benchmarkSymbol: string;
  lookbackDays?: number;
}): TearsheetFactors | null {
  const {
    positions,
    sectorBySymbol,
    posBarsBySecId,
    factorBarsBySymbol,
    navGbp,
    benchmarkSymbol,
    lookbackDays = 252,
  } = params;

  const openEquities = positions.filter((p) => !p.isCash && p.side !== "FLAT");
  if (openEquities.length === 0) return null;

  const benchUpper = benchmarkSymbol.trim().toUpperCase();
  const marketProxy: MarketProxy = (MARKET_PROXIES as readonly string[]).includes(benchUpper)
    ? (benchUpper as MarketProxy)
    : "SPY";

  const riskPositions: RiskPositionInput[] = openEquities.map((p) => ({
    symbol: p.symbol.toUpperCase(),
    name: p.name,
    exchange: p.exchange,
    sector: sectorBySymbol[p.symbol.toUpperCase()] ?? null,
    currency: p.currency,
    quantity: p.quantity,
    priceLocal: p.livePriceLocal,
    marketValueGbp: p.marketValueGbp,
  }));

  const toClosePoints = (bars: readonly Bar[] | undefined): DailyClosePoint[] =>
    (bars ?? [])
      .filter((b) => Number.isFinite(b.close) && b.close > 0)
      .map((b) => ({ date: b.date, close: b.close }));

  const positionSeries: Record<string, DailyClosePoint[]> = {};
  for (const p of openEquities) {
    positionSeries[p.symbol.toUpperCase()] = toClosePoints(posBarsBySecId[p.securityId]);
  }

  const factorSeries: Record<string, DailyClosePoint[]> = {};
  for (const [sym, bars] of Object.entries(factorBarsBySymbol)) {
    factorSeries[sym.toUpperCase()] = toClosePoints(bars);
  }

  const model = computeFactorModel({
    positions: riskPositions,
    positionSeries,
    factorSeries,
    navGbp,
    marketProxy,
    enabledMacros: ["rates"],
    lookbackDays,
  });

  if (!model.portfolio) return null;

  const marketIdx = model.factors.findIndex((f) => f.key === "market");
  const ratesIdx = model.factors.findIndex((f) => f.key === "rates");
  const marketBeta = marketIdx >= 0 ? (model.portfolio.betas[marketIdx] ?? 0) : 0;
  const ratesBeta = ratesIdx >= 0 ? (model.portfolio.betas[ratesIdx] ?? null) : null;

  // Portfolio-weighted industry beta exposure grouped by sector ETF.
  const etfMap = new Map<string, { etf: string; sector: string; beta: number }>();
  for (const h of model.holdings) {
    const indBeta = h.betaByKey["industry"];
    if (indBeta === null || indBeta === undefined || !Number.isFinite(indBeta)) continue;
    const w = h.weightPct / 100;
    const contrib = w * indBeta;
    const sector = h.sector || "Unclassified";
    const existing = etfMap.get(h.sectorEtf);
    if (existing) {
      existing.beta += contrib;
    } else {
      etfMap.set(h.sectorEtf, { etf: h.sectorEtf, sector, beta: contrib });
    }
  }
  const industryBetas: TearsheetIndustryBeta[] = [...etfMap.values()].sort(
    (a, b) => Math.abs(b.beta) - Math.abs(a.beta) || a.etf.localeCompare(b.etf),
  );

  return {
    marketProxy: model.marketProxy,
    marketBeta,
    industryBetas,
    ratesBeta,
    r2: model.portfolio.r2,
    systematicPct: model.portfolio.decomp.factorTotalVarPct,
    idioPct: model.portfolio.decomp.idioVarPct,
  };
}

export function buildTearsheetData(params: {
  fundName: string;
  strategy: string | null;
  baseCurrency: string;
  benchmarkSymbol: string;
  period: ReportPeriod;
  customFrom?: string;
  customTo?: string;
  valuation: PortfolioValuation;
  rawCurve: readonly CurvePoint[];
  sectorBySymbol?: Record<string, string | undefined>;
  holdingMoves?: HoldingPeriodMove[];
  factors?: TearsheetFactors | null;
  commentary?: CommentaryNote | null;
  generatedAtIso?: string;
  topN?: number;
}): TearsheetData {
  const { valuation, period } = params;
  const topN = params.topN ?? 10;
  const slicedCurve = sliceCurveByPeriod(params.rawCurve, period, params.customTo, params.customFrom);
  const curveStats = computeCurveRiskStats(slicedCurve);
  const monthlyReturns = buildMonthlyReturnMatrix(params.rawCurve);

  let posMonths = 0;
  let totalMonths = 0;
  for (const yr of monthlyReturns) {
    for (const m of yr.months) {
      if (m !== null && Number.isFinite(m)) {
        totalMonths += 1;
        if (m > 0) posMonths += 1;
      }
    }
  }

  const nav = valuation.totalNavGbp;
  const pctOfNav = (v: number) => (Math.abs(nav) > 1e-9 ? (v / nav) * 100 : 0);

  const toHolding = (p: ValuatedPosition): HoldingSummary => ({
    symbol: p.symbol,
    name: p.name,
    currency: p.currency,
    sector: params.sectorBySymbol?.[p.symbol.toUpperCase()]?.trim() || "Unclassified",
    side: p.side === "SHORT" ? "SHORT" : "LONG",
    quantity: p.quantity,
    marketValueGbp: p.marketValueGbp,
    weightNavPct: p.weightNavPct,
    unrealisedPnlPct: p.unrealisedPnlPct,
  });

  const equities = valuation.openPositions.filter((p) => !p.isCash && p.side !== "FLAT");
  const topLongs = equities
    .filter((p) => p.side === "LONG")
    .sort((a, b) => b.marketValueGbp - a.marketValueGbp)
    .slice(0, topN)
    .map(toHolding);
  const topShorts = equities
    .filter((p) => p.side === "SHORT")
    .sort((a, b) => Math.abs(b.marketValueGbp) - Math.abs(a.marketValueGbp))
    .slice(0, topN)
    .map(toHolding);

  const sectorMap = new Map<string, number>();
  for (const p of equities) {
    const sector = params.sectorBySymbol?.[p.symbol.toUpperCase()]?.trim() || "Unclassified";
    sectorMap.set(sector, (sectorMap.get(sector) ?? 0) + Math.abs(p.marketValueGbp));
  }
  const sectorExposure: ExposureBucket[] = [...sectorMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([label, valueGbp]) => ({ label, valueGbp, weightNavPct: pctOfNav(valueGbp) }));

  const currencyExposure: ExposureBucket[] = valuation.currencyBreakdown.map((c) => ({
    label: c.currency,
    valueGbp: c.valueGbp,
    weightNavPct: c.weightNavPct,
  }));

  const cashGbp = valuation.freeCashGbp + valuation.foreignCashGbp;
  const metrics: TearsheetMetrics = {
    navGbp: valuation.totalNavGbp,
    startingCapitalGbp: valuation.startingCapitalGbp,
    periodReturnPct: curveStats.periodReturnPct,
    benchmarkReturnPct: curveStats.benchmarkReturnPct,
    activeReturnPct: curveStats.activeReturnPct,
    annualisedVolPct: curveStats.annualisedVolPct,
    sharpe: curveStats.sharpe,
    alphaAnnPct: curveStats.alphaAnnPct,
    maxDrawdownPct: curveStats.maxDrawdownPct,
    var10d95Pct: curveStats.var10d95Pct,
    var10d99Pct: curveStats.var10d99Pct,
    positiveMonthsPct: totalMonths > 0 ? (posMonths / totalMonths) * 100 : null,
    longExposureGbp: valuation.longMarketValueGbp,
    longExposurePct: pctOfNav(valuation.longMarketValueGbp),
    shortExposureGbp: valuation.shortMarketValueGbp,
    shortExposurePct: pctOfNav(valuation.shortMarketValueGbp),
    grossExposureGbp: valuation.grossExposureGbp,
    grossExposurePct: valuation.grossExposurePct,
    netExposureGbp: valuation.netExposureGbp,
    netExposurePct: valuation.netExposurePct,
    cashGbp,
    cashPct: pctOfNav(cashGbp),
  };

  return {
    fundName: params.fundName,
    strategy: params.strategy,
    baseCurrency: params.baseCurrency,
    benchmarkSymbol: params.benchmarkSymbol,
    period,
    periodStart: slicedCurve[0]?.date ?? null,
    periodEnd: slicedCurve[slicedCurve.length - 1]?.date ?? null,
    generatedAtIso: params.generatedAtIso ?? new Date().toISOString(),
    metrics,
    curve: slicedCurve,
    monthlyReturns,
    topLongs,
    topShorts,
    holdingMoves: params.holdingMoves ?? [],
    factors: params.factors ?? null,
    currencyExposure,
    sectorExposure,
    commentary: params.commentary ?? null,
  };
}

function fmtOptPct(v: number | null, signed = true): string {
  return v !== null && Number.isFinite(v) ? formatPct(v, { signed }) : "—";
}

function fmtOptNum(v: number | null, decimals = 2): string {
  return v !== null && Number.isFinite(v) ? v.toFixed(decimals) : "—";
}

const MONEY_FMT = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function fmtMoneyVal(v: number, ccy: string): string {
  return `${MONEY_FMT.format(v)} ${ccy}`;
}

export function buildMarkdownTearsheet(data: TearsheetData): string {
  const m = data.metrics;
  const ccy = data.baseCurrency;
  const lines: string[] = [];

  lines.push(`# ${data.fundName} — Tearsheet (${data.period})`);
  if (data.strategy) lines.push(`> ${data.strategy}`);
  lines.push("");
  lines.push(
    `**Window:** ${data.periodStart ?? "—"} to ${data.periodEnd ?? "—"} · **Benchmark:** ${data.benchmarkSymbol} · **Generated:** ${formatTimestamp(data.generatedAtIso)}`,
  );
  lines.push("");

  lines.push("## Summary Metrics");
  lines.push("| Metric | Value |");
  lines.push("| --- | ---: |");
  lines.push(`| NAV | ${fmtMoneyVal(m.navGbp, ccy)} |`);
  lines.push(`| Period Return | ${fmtOptPct(m.periodReturnPct)} |`);
  lines.push(`| Benchmark (${escapeMdCell(data.benchmarkSymbol)}) | ${fmtOptPct(m.benchmarkReturnPct)} |`);
  lines.push(`| Active Return | ${fmtOptPct(m.activeReturnPct)} |`);
  lines.push(`| Annualised Vol | ${fmtOptPct(m.annualisedVolPct, false)} |`);
  lines.push(`| Sharpe | ${fmtOptNum(m.sharpe)} |`);
  lines.push(`| Alpha (Ann.) | ${fmtOptPct(m.alphaAnnPct)} |`);
  lines.push(`| Max Drawdown | ${fmtOptPct(m.maxDrawdownPct)} |`);
  lines.push(`| 10D VaR (95%) | ${fmtOptPct(m.var10d95Pct, false)} |`);
  lines.push(`| 10D VaR (99%) | ${fmtOptPct(m.var10d99Pct, false)} |`);
  lines.push(`| Gross Exposure | ${fmtOptPct(m.grossExposurePct, false)} (${fmtMoneyVal(m.grossExposureGbp, ccy)}) |`);
  lines.push(`| Net Exposure | ${fmtOptPct(m.netExposurePct, true)} (${fmtMoneyVal(m.netExposureGbp, ccy)}) |`);
  lines.push(`| Cash | ${fmtOptPct(m.cashPct, false)} (${fmtMoneyVal(m.cashGbp, ccy)}) |`);
  lines.push("");

  if (data.monthlyReturns.length > 0) {
    lines.push("## Monthly Returns (%)");
    lines.push(`| Year | ${MONTH_LABELS.join(" | ")} | YTD |`);
    lines.push(`| --- | ${MONTH_LABELS.map(() => "---:").join(" | ")} | ---: |`);
    for (const row of data.monthlyReturns) {
      const cells = row.months.map((v) => (v !== null ? fmtOptPct(v) : "—"));
      lines.push(`| ${row.year} | ${cells.join(" | ")} | ${fmtOptPct(row.ytdPct)} |`);
    }
    lines.push("");
  }

  lines.push("## Top Long Holdings");
  if (data.topLongs.length === 0) {
    lines.push("_No open long positions._");
  } else {
    lines.push(`| Symbol | Name | Sector | MV (${ccy}) | Weight | Unreal. % |`);
    lines.push("| --- | --- | --- | ---: | ---: | ---: |");
    for (const h of data.topLongs) {
      lines.push(
        `| ${escapeMdCell(h.symbol)} | ${escapeMdCell(h.name)} | ${escapeMdCell(h.sector)} | ${fmtMoneyVal(h.marketValueGbp, ccy)} | ${fmtOptPct(h.weightNavPct, false)} | ${fmtOptPct(h.unrealisedPnlPct)} |`,
      );
    }
  }
  lines.push("");

  lines.push("## Top Short Holdings");
  if (data.topShorts.length === 0) {
    lines.push("_No open short positions._");
  } else {
    lines.push(`| Symbol | Name | Sector | MV (${ccy}) | Weight | Unreal. % |`);
    lines.push("| --- | --- | --- | ---: | ---: | ---: |");
    for (const h of data.topShorts) {
      lines.push(
        `| ${escapeMdCell(h.symbol)} | ${escapeMdCell(h.name)} | ${escapeMdCell(h.sector)} | ${fmtMoneyVal(h.marketValueGbp, ccy)} | ${fmtOptPct(h.weightNavPct, false)} | ${fmtOptPct(h.unrealisedPnlPct)} |`,
      );
    }
  }
  lines.push("");

  lines.push("## Currency Exposure");
  if (data.currencyExposure.length === 0) {
    lines.push("_No currency breakdown available._");
  } else {
    lines.push(`| Currency | MV (${ccy}) | Weight |`);
    lines.push("| --- | ---: | ---: |");
    for (const c of data.currencyExposure) {
      lines.push(`| ${escapeMdCell(c.label)} | ${fmtMoneyVal(c.valueGbp, ccy)} | ${fmtOptPct(c.weightNavPct, false)} |`);
    }
  }
  lines.push("");

  if (data.sectorExposure.length > 0) {
    lines.push("## Sector Exposure (Gross)");
    lines.push(`| Sector | Gross MV (${ccy}) | % NAV |`);
    lines.push("| --- | ---: | ---: |");
    for (const s of data.sectorExposure) {
      lines.push(`| ${escapeMdCell(s.label)} | ${fmtMoneyVal(s.valueGbp, ccy)} | ${fmtOptPct(s.weightNavPct, false)} |`);
    }
    lines.push("");
  }

  if (data.holdingMoves.length > 0) {
    lines.push(`## Period P&L & Holding Moves (${data.period})`);
    lines.push(`| Symbol | Side | Weight | Start | End | Move % | Local P&L (${ccy}) | FX P&L (${ccy}) | Period P&L (${ccy}) | Contrib (bps) |`);
    lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const r of data.holdingMoves) {
      const bps = r.contribBps !== null && Number.isFinite(r.contribBps) ? `${r.contribBps >= 0 ? "+" : ""}${r.contribBps.toFixed(1)}` : "—";
      lines.push(
        `| ${escapeMdCell(r.symbol)} | ${r.side} | ${fmtOptPct(r.weightNavPct, false)} | ${r.startPrice.toFixed(2)} | ${r.endPrice.toFixed(2)} | ${fmtOptPct(r.periodMovePct)} | ${fmtMoneyVal(r.localPnlGbp, ccy)} | ${fmtMoneyVal(r.fxPnlGbp, ccy)} | ${fmtMoneyVal(r.periodPnlGbp, ccy)} | ${bps} |`,
      );
    }
    lines.push("");
  }

  if (data.factors) {
    const f = data.factors;
    lines.push("## Multi-Factor Exposures");
    lines.push("| Factor | Exposure / Value |");
    lines.push("| --- | ---: |");
    lines.push(`| Market Beta (${escapeMdCell(f.marketProxy)}) | ${fmtOptNum(f.marketBeta)} |`);
    for (const ib of f.industryBetas) {
      lines.push(`| Industry ${escapeMdCell(ib.etf)} (${escapeMdCell(ib.sector)}) | ${fmtOptNum(ib.beta)} |`);
    }
    lines.push(`| Rates Beta (TLT ⊥ M,I) | ${fmtOptNum(f.ratesBeta)} |`);
    lines.push(`| R² | ${fmtOptPct(f.r2 * 100, false)} |`);
    lines.push(`| Systematic / Idiosyncratic | ${fmtOptPct(f.systematicPct, false)} / ${fmtOptPct(f.idioPct, false)} |`);
    lines.push("");
  }

  if (data.commentary) {
    lines.push(`## PM Commentary — ${data.commentary.title}`);
    lines.push(`_${data.commentary.author} · ${formatTimestamp(data.commentary.updatedAt)}_`);
    lines.push("");
    lines.push(data.commentary.body);
    lines.push("");
  }

  return lines.join("\n");
}

function renderHtmlHoldingsTable(rows: readonly HoldingSummary[], ccy: string): string {
  if (rows.length === 0) return `<p class="muted">No open positions.</p>`;
  const body = rows
    .map(
      (h) => `<tr>
        <td><strong>${escapeHtml(h.symbol)}</strong></td>
        <td>${escapeHtml(h.name)}</td>
        <td>${escapeHtml(h.sector)}</td>
        <td class="num">${escapeHtml(fmtMoneyVal(h.marketValueGbp, ccy))}</td>
        <td class="num">${escapeHtml(fmtOptPct(h.weightNavPct, false))}</td>
        <td class="num ${h.unrealisedPnlPct >= 0 ? "up" : "down"}">${escapeHtml(fmtOptPct(h.unrealisedPnlPct))}</td>
      </tr>`,
    )
    .join("\n");
  return `<table>
    <thead><tr><th>Symbol</th><th>Name</th><th>Sector</th><th class="num">MV (${escapeHtml(ccy)})</th><th class="num">Weight</th><th class="num">Unreal. %</th></tr></thead>
    <tbody>${body}</tbody>
  </table>`;
}

/**
 * Generates a standalone printable HTML tearsheet using shared light theme tokens.
 * All dynamic strings are strictly HTML-escaped so the output is safe against XSS.
 */
export function buildHtmlTearsheet(data: TearsheetData): string {
  const t = themes.light;
  const m = data.metrics;
  const ccy = data.baseCurrency;

  const monthlySection =
    data.monthlyReturns.length === 0
      ? `<p class="muted">Insufficient history for monthly matrix.</p>`
      : `<table>
          <thead><tr><th>Year</th>${MONTH_LABELS.map((lbl) => `<th class="num">${lbl}</th>`).join("")}<th class="num">YTD</th></tr></thead>
          <tbody>
            ${data.monthlyReturns
              .map(
                (yr) => `<tr>
                  <td><strong>${yr.year}</strong></td>
                  ${yr.months
                    .map((v) =>
                      v === null
                        ? `<td class="num muted">—</td>`
                        : `<td class="num ${v >= 0 ? "up" : "down"}">${escapeHtml(fmtOptPct(v))}</td>`,
                    )
                    .join("")}
                  <td class="num ${yr.ytdPct === null ? "muted" : yr.ytdPct >= 0 ? "up" : "down"}"><strong>${escapeHtml(fmtOptPct(yr.ytdPct))}</strong></td>
                </tr>`,
              )
              .join("\n")}
          </tbody>
        </table>`;

  const ccySection =
    data.currencyExposure.length === 0
      ? `<p class="muted">No currency exposure data.</p>`
      : `<table>
          <thead><tr><th>Currency</th><th class="num">Value (${escapeHtml(ccy)})</th><th class="num">% NAV</th></tr></thead>
          <tbody>
            ${data.currencyExposure
              .map(
                (c) => `<tr><td>${escapeHtml(c.label)}</td><td class="num">${escapeHtml(fmtMoneyVal(c.valueGbp, ccy))}</td><td class="num">${escapeHtml(fmtOptPct(c.weightNavPct, false))}</td></tr>`,
              )
              .join("\n")}
          </tbody>
        </table>`;

  const sectorSection =
    data.sectorExposure.length === 0
      ? `<p class="muted">No sector exposure data.</p>`
      : `<table>
          <thead><tr><th>Sector</th><th class="num">Gross MV (${escapeHtml(ccy)})</th><th class="num">% NAV</th></tr></thead>
          <tbody>
            ${data.sectorExposure
              .map(
                (s) => `<tr><td>${escapeHtml(s.label)}</td><td class="num">${escapeHtml(fmtMoneyVal(s.valueGbp, ccy))}</td><td class="num">${escapeHtml(fmtOptPct(s.weightNavPct, false))}</td></tr>`,
              )
              .join("\n")}
          </tbody>
        </table>`;

  const movesSection =
    data.holdingMoves.length === 0
      ? ""
      : `<section>
          <h2>Period P&amp;L &amp; Holding Moves (${escapeHtml(data.period)})</h2>
          <table>
            <thead>
              <tr>
                <th>Symbol</th>
                <th>Side</th>
                <th class="num">Weight</th>
                <th class="num">Start</th>
                <th class="num">End</th>
                <th class="num">Period Move %</th>
                <th class="num">Local P&amp;L (${escapeHtml(ccy)})</th>
                <th class="num">FX P&amp;L (${escapeHtml(ccy)})</th>
                <th class="num">Period P&amp;L (${escapeHtml(ccy)})</th>
                <th class="num">Contrib (bps)</th>
              </tr>
            </thead>
            <tbody>
              ${data.holdingMoves
                .map((r) => {
                  const bps =
                    r.contribBps !== null && Number.isFinite(r.contribBps)
                      ? `${r.contribBps >= 0 ? "+" : ""}${r.contribBps.toFixed(1)}`
                      : "—";
                  const moveCls = r.periodMovePct === null ? "muted" : r.periodMovePct >= 0 ? "up" : "down";
                  const pnlCls = r.periodPnlGbp >= 0 ? "up" : "down";
                  return `<tr>
                    <td><strong>${escapeHtml(r.symbol)}</strong></td>
                    <td>${escapeHtml(r.side)}</td>
                    <td class="num">${escapeHtml(fmtOptPct(r.weightNavPct, false))}</td>
                    <td class="num">${escapeHtml(r.startPrice.toFixed(2))}</td>
                    <td class="num">${escapeHtml(r.endPrice.toFixed(2))}</td>
                    <td class="num ${moveCls}">${escapeHtml(fmtOptPct(r.periodMovePct))}</td>
                    <td class="num ${r.localPnlGbp >= 0 ? "up" : "down"}">${escapeHtml(fmtMoneyVal(r.localPnlGbp, ccy))}</td>
                    <td class="num ${r.fxPnlGbp >= 0 ? "up" : "down"}">${escapeHtml(fmtMoneyVal(r.fxPnlGbp, ccy))}</td>
                    <td class="num ${pnlCls}"><strong>${escapeHtml(fmtMoneyVal(r.periodPnlGbp, ccy))}</strong></td>
                    <td class="num ${pnlCls}">${escapeHtml(bps)}</td>
                  </tr>`;
                })
                .join("\n")}
            </tbody>
          </table>
        </section>`;

  const factorsSection = !data.factors
    ? ""
    : `<section>
        <h2>Multi-Factor Exposures</h2>
        <table>
          <thead><tr><th>Factor</th><th class="num">Exposure / Value</th></tr></thead>
          <tbody>
            <tr><td>Market Beta (${escapeHtml(data.factors.marketProxy)})</td><td class="num">${escapeHtml(fmtOptNum(data.factors.marketBeta))}</td></tr>
            ${data.factors.industryBetas
              .map(
                (ib) =>
                  `<tr><td>Industry ${escapeHtml(ib.etf)} (${escapeHtml(ib.sector)})</td><td class="num">${escapeHtml(fmtOptNum(ib.beta))}</td></tr>`,
              )
              .join("\n")}
            <tr><td>Rates Beta (TLT ⊥ M,I)</td><td class="num">${escapeHtml(fmtOptNum(data.factors.ratesBeta))}</td></tr>
            <tr><td>R²</td><td class="num">${escapeHtml(fmtOptPct(data.factors.r2 * 100, false))}</td></tr>
            <tr><td>Systematic / Idiosyncratic</td><td class="num">${escapeHtml(fmtOptPct(data.factors.systematicPct, false))} / ${escapeHtml(fmtOptPct(data.factors.idioPct, false))}</td></tr>
          </tbody>
        </table>
      </section>`;

  const commentarySection = data.commentary
    ? `<section>
        <h2>PM Commentary — ${escapeHtml(data.commentary.title)}</h2>
        <p class="meta">${escapeHtml(data.commentary.author)} · ${escapeHtml(formatTimestamp(data.commentary.updatedAt))}</p>
        <div class="commentary">${escapeHtml(data.commentary.body).replaceAll("\n", "<br>")}</div>
      </section>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(data.fundName)} — ${escapeHtml(data.period)} Tearsheet</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px 28px;
      font-family: Arial, sans-serif;
      font-size: 12px;
      line-height: 1.45;
      color: ${t.text};
      background: ${t.bg};
    }
    header {
      border-bottom: 2px solid ${t.accent};
      padding-bottom: 10px;
      margin-bottom: 16px;
    }
    h1 { margin: 0 0 4px; font-size: 20px; }
    h2 {
      margin: 18px 0 6px;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: ${t.accent};
      border-bottom: 1px solid ${t.border};
      padding-bottom: 3px;
    }
    .meta { color: ${t.textMuted}; font-size: 11px; margin: 2px 0 0; }
    .kpis {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
      margin: 12px 0;
    }
    .kpi {
      border: 1px solid ${t.border};
      background: ${t.surface};
      padding: 8px 10px;
    }
    .kpi-label {
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: ${t.textMuted};
    }
    .kpi-value {
      font-size: 15px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      margin-top: 2px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 4px;
      font-variant-numeric: tabular-nums;
    }
    th, td {
      border: 1px solid ${t.border};
      padding: 4px 6px;
      text-align: left;
    }
    th {
      background: ${t.surface};
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: ${t.textMuted};
    }
    .num { text-align: right; }
    .up { color: ${t.up}; }
    .down { color: ${t.down}; }
    .muted { color: ${t.textMuted}; }
    .grid-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 14px;
    }
    .commentary {
      border: 1px solid ${t.border};
      background: ${t.surface};
      padding: 10px 12px;
      white-space: pre-wrap;
    }
    footer {
      margin-top: 20px;
      padding-top: 8px;
      border-top: 1px solid ${t.border};
      font-size: 10px;
      color: ${t.textMuted};
    }
    @media print {
      body { padding: 12px; }
      section { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <header>
    <h1>${escapeHtml(data.fundName)} — ${escapeHtml(data.period)} Tearsheet</h1>
    ${data.strategy ? `<p>${escapeHtml(data.strategy)}</p>` : ""}
    <p class="meta">Window: ${escapeHtml(data.periodStart ?? "—")} to ${escapeHtml(data.periodEnd ?? "—")} · Benchmark: ${escapeHtml(data.benchmarkSymbol)} · Generated: ${escapeHtml(formatTimestamp(data.generatedAtIso))}</p>
  </header>

  <section class="kpis">
    <div class="kpi"><div class="kpi-label">NAV</div><div class="kpi-value">${escapeHtml(fmtMoneyVal(m.navGbp, ccy))}</div></div>
    <div class="kpi"><div class="kpi-label">Period Return</div><div class="kpi-value ${m.periodReturnPct === null ? "" : m.periodReturnPct >= 0 ? "up" : "down"}">${escapeHtml(fmtOptPct(m.periodReturnPct))}</div></div>
    <div class="kpi"><div class="kpi-label">Benchmark (${escapeHtml(data.benchmarkSymbol)})</div><div class="kpi-value">${escapeHtml(fmtOptPct(m.benchmarkReturnPct))}</div></div>
    <div class="kpi"><div class="kpi-label">Active Return</div><div class="kpi-value ${m.activeReturnPct === null ? "" : m.activeReturnPct >= 0 ? "up" : "down"}">${escapeHtml(fmtOptPct(m.activeReturnPct))}</div></div>
    <div class="kpi"><div class="kpi-label">Annualised Vol</div><div class="kpi-value">${escapeHtml(fmtOptPct(m.annualisedVolPct, false))}</div></div>
    <div class="kpi"><div class="kpi-label">Sharpe</div><div class="kpi-value">${escapeHtml(fmtOptNum(m.sharpe))}</div></div>
    <div class="kpi"><div class="kpi-label">Alpha (Ann.)</div><div class="kpi-value ${m.alphaAnnPct === null ? "" : m.alphaAnnPct >= 0 ? "up" : "down"}">${escapeHtml(fmtOptPct(m.alphaAnnPct))}</div></div>
    <div class="kpi"><div class="kpi-label">Max Drawdown</div><div class="kpi-value down">${escapeHtml(fmtOptPct(m.maxDrawdownPct))}</div></div>
    <div class="kpi"><div class="kpi-label">10D VaR (95 / 99)</div><div class="kpi-value down">${escapeHtml(fmtOptPct(m.var10d95Pct, false))} / ${escapeHtml(fmtOptPct(m.var10d99Pct, false))}</div></div>
    <div class="kpi"><div class="kpi-label">Gross / Net</div><div class="kpi-value">${escapeHtml(fmtOptPct(m.grossExposurePct, false))} / ${escapeHtml(fmtOptPct(m.netExposurePct, true))}</div></div>
  </section>

  <section>
    <h2>Monthly Returns (%)</h2>
    ${monthlySection}
  </section>

  ${movesSection}

  ${factorsSection}

  <div class="grid-2">
    <section>
      <h2>Top Long Holdings</h2>
      ${renderHtmlHoldingsTable(data.topLongs, ccy)}
    </section>
    <section>
      <h2>Top Short Holdings</h2>
      ${renderHtmlHoldingsTable(data.topShorts, ccy)}
    </section>
  </div>

  <div class="grid-2">
    <section>
      <h2>Currency Exposure</h2>
      ${ccySection}
    </section>
    <section>
      <h2>Sector Exposure (Gross)</h2>
      ${sectorSection}
    </section>
  </div>

  ${commentarySection}

  <footer>
    Internal research tearsheet generated by Claudia Securities Terminal. Amounts are reported in ${escapeHtml(ccy)}.
  </footer>
</body>
</html>`;
}

/**
 * Builds the consolidated weekly investor report combining NAV/return KPIs, realised Sharpe/alpha,
 * factor P&L attribution, executed trades in [fromDate, toDate], weekly movers, and commentary.
 */
export function buildWeeklyInvestorReportData(params: {
  fundName: string;
  strategy: string | null;
  baseCurrency: string;
  benchmarkSymbol: string;
  fromDate: string;
  toDate: string;
  valuation: PortfolioValuation;
  trades: readonly Trade[];
  rawCurve: readonly CurvePoint[];
  sectorBySymbol?: Record<string, string | undefined>;
  movers?: HoldingPeriodMove[];
  factors?: TearsheetFactors | null;
  factorPnlBreakdown?: {
    marketPnlGbp: number;
    industryPnlGbp: number;
    macroPnlGbp: number;
    alphaPnlGbp: number;
  } | null;
  commentaryText?: string;
  generatedAtIso?: string;
  liveFx?: Record<string, { rate: string }>;
}): WeeklyInvestorReportData {
  const { valuation, fromDate, toDate, baseCurrency, benchmarkSymbol } = params;
  const navGbp = valuation.totalNavGbp;

  // Full-history stats for current realised Sharpe, Alpha, Vol, Drawdown
  const fullStats = computeCurveRiskStats(params.rawCurve);
  let currentDrawdownPct: number | null = null;
  const validFull = params.rawCurve.filter((p) => Number.isFinite(p.nav) && p.nav > 0).sort((a, b) => a.date.localeCompare(b.date));
  if (validFull.length > 0) {
    let peak = validFull[0]!.nav;
    for (const pt of validFull) if (pt.nav > peak) peak = pt.nav;
    const lastNav = validFull[validFull.length - 1]!.nav;
    if (peak > 0) currentDrawdownPct = Math.max(0, ((peak - lastNav) / peak) * 100);
  }

  // Weekly curve slice (keep prior point before fromDate as baseline)
  let prior: CurvePoint | null = null;
  const inside: CurvePoint[] = [];
  for (const pt of validFull) {
    if (pt.date < fromDate) prior = pt;
    else if (pt.date <= toDate) inside.push(pt);
  }
  const weekCurve = prior ? [prior, ...inside] : inside;
  const weekStats = computeCurveRiskStats(weekCurve);

  // Filter booked trades executed within [fromDate, toDate] (excluding auto-linked CASH legs for display)
  const booked = effectiveBookedTrades(params.trades).filter(
    (t) => t.tradeDate >= fromDate && t.tradeDate <= toDate && !(t.exchange.toUpperCase() === "CASH" && t.linkedTradeId),
  );

  let buyNotionalGbp = 0;
  let sellNotionalGbp = 0;
  let shortNotionalGbp = 0;
  let coverNotionalGbp = 0;
  let totalFeesGbp = 0;

  const weeklyTrades: WeeklyTradeRow[] = booked.map((t) => {
    const qty = Number(t.quantity) || 0;
    const px = Number(t.price) || 0;
    const fees = Number(t.fees) || 0;
    const ccy = t.currency.toUpperCase();
    const fxRaw = t.fxRate ? Number(t.fxRate) : NaN;
    const fxLive = params.liveFx?.[ccy] ? Number(params.liveFx[ccy]!.rate) : NaN;
    const fxToGbp =
      ccy === baseCurrency.toUpperCase()
        ? 1
        : ccy === "GBX"
          ? 0.01
          : Number.isFinite(fxRaw) && fxRaw > 0
            ? fxRaw
            : Number.isFinite(fxLive) && fxLive > 0
              ? fxLive
              : 1;
    const notionalGbp = qty * px * fxToGbp;
    const feesGbp = fees * fxToGbp;
    if (t.side === "buy") buyNotionalGbp += notionalGbp;
    else if (t.side === "sell") sellNotionalGbp += notionalGbp;
    else if (t.side === "short") shortNotionalGbp += notionalGbp;
    else if (t.side === "cover") coverNotionalGbp += notionalGbp;
    totalFeesGbp += feesGbp;
    return {
      tradeId: t.tradeId,
      tradeDate: t.tradeDate,
      side: t.side.toUpperCase(),
      symbol: t.symbol.toUpperCase(),
      exchange: t.exchange.toUpperCase(),
      currency: ccy,
      quantity: qty,
      priceLocal: px,
      fxToGbp,
      notionalGbp,
      feesGbp,
      note: t.note,
    };
  });

  const totalNotionalGbp = buyNotionalGbp + sellNotionalGbp + shortNotionalGbp + coverNotionalGbp;
  const activity: WeeklyActivitySummary = {
    tradeCount: weeklyTrades.length,
    buyNotionalGbp,
    sellNotionalGbp,
    shortNotionalGbp,
    coverNotionalGbp,
    totalNotionalGbp,
    totalFeesGbp,
    turnoverPctNav: navGbp > 0 ? (totalNotionalGbp / navGbp) * 100 : 0,
  };

  const movers = params.movers ?? [];
  let localPnlGbp = 0;
  let fxPnlGbp = 0;
  let totalPnlGbp = 0;
  let longPnlGbp = 0;
  let shortPnlGbp = 0;
  for (const m of movers) {
    localPnlGbp += m.localPnlGbp;
    fxPnlGbp += m.fxPnlGbp;
    totalPnlGbp += m.periodPnlGbp;
    if (m.side === "SHORT") shortPnlGbp += m.periodPnlGbp;
    else longPnlGbp += m.periodPnlGbp;
  }
  const crossPnlGbp = totalPnlGbp - localPnlGbp - fxPnlGbp;

  const pnl: WeeklyPnlSummary = {
    totalPnlGbp,
    localPnlGbp,
    fxPnlGbp,
    crossPnlGbp,
    longPnlGbp,
    shortPnlGbp,
    marketPnlGbp: params.factorPnlBreakdown?.marketPnlGbp ?? null,
    industryPnlGbp: params.factorPnlBreakdown?.industryPnlGbp ?? null,
    macroPnlGbp: params.factorPnlBreakdown?.macroPnlGbp ?? null,
    alphaPnlGbp: params.factorPnlBreakdown?.alphaPnlGbp ?? null,
  };

  const pctOfNav = (v: number) => (Math.abs(navGbp) > 1e-9 ? (v / navGbp) * 100 : 0);
  const toHolding = (p: ValuatedPosition): HoldingSummary => ({
    symbol: p.symbol,
    name: p.name,
    currency: p.currency,
    sector: params.sectorBySymbol?.[p.symbol.toUpperCase()]?.trim() || "Unclassified",
    side: p.side === "SHORT" ? "SHORT" : "LONG",
    quantity: p.quantity,
    marketValueGbp: p.marketValueGbp,
    weightNavPct: p.weightNavPct,
    unrealisedPnlPct: p.unrealisedPnlPct,
  });

  const equities = valuation.openPositions.filter((p) => !p.isCash && p.side !== "FLAT");
  const topLongs = equities.filter((p) => p.side === "LONG").sort((a, b) => b.marketValueGbp - a.marketValueGbp).slice(0, 8).map(toHolding);
  const topShorts = equities.filter((p) => p.side === "SHORT").sort((a, b) => Math.abs(b.marketValueGbp) - Math.abs(a.marketValueGbp)).slice(0, 8).map(toHolding);

  const sectorMap = new Map<string, number>();
  for (const p of equities) {
    const sector = params.sectorBySymbol?.[p.symbol.toUpperCase()]?.trim() || "Unclassified";
    sectorMap.set(sector, (sectorMap.get(sector) ?? 0) + Math.abs(p.marketValueGbp));
  }
  const sectorExposure = [...sectorMap.entries()].sort((a, b) => b[1] - a[1]).map(([label, valueGbp]) => ({
    label,
    valueGbp,
    weightNavPct: pctOfNav(valueGbp),
  }));
  const currencyExposure = valuation.currencyBreakdown.map((c) => ({
    label: c.currency,
    valueGbp: c.valueGbp,
    weightNavPct: c.weightNavPct,
  }));

  const cashGbp = valuation.freeCashGbp + valuation.foreignCashGbp;
  return {
    fundName: params.fundName,
    strategy: params.strategy,
    baseCurrency,
    benchmarkSymbol,
    fromDate,
    toDate,
    generatedAtIso: params.generatedAtIso ?? new Date().toISOString(),
    navGbp,
    overallReturnPct: fullStats.periodReturnPct,
    weeklyReturnPct: weekStats.periodReturnPct,
    benchmarkReturnPct: weekStats.benchmarkReturnPct,
    activeReturnPct: weekStats.activeReturnPct,
    currentSharpe: fullStats.sharpe,
    currentAlphaAnnPct: fullStats.alphaAnnPct,
    currentDrawdownPct,
    annualVolPct: fullStats.annualisedVolPct,
    grossExposurePct: valuation.grossExposurePct,
    netExposurePct: valuation.netExposurePct,
    cashPct: pctOfNav(cashGbp),
    pnl,
    activity,
    trades: weeklyTrades,
    movers,
    topLongs,
    topShorts,
    sectorExposure,
    currencyExposure,
    factors: params.factors ?? null,
    curve: weekCurve.length >= 2 ? weekCurve : validFull.slice(-22),
    historicalCurve: validFull,
    commentaryText: params.commentaryText?.trim() ?? "",
  };
}

export function buildWeeklyMarkdown(r: WeeklyInvestorReportData): string {
  const ccy = r.baseCurrency;
  const lines: string[] = [];
  lines.push(`# ${r.fundName} — Weekly Investor Report`);
  lines.push(`**Period:** ${r.fromDate} to ${r.toDate} · **Benchmark:** ${r.benchmarkSymbol} · **Generated:** ${formatTimestamp(r.generatedAtIso)}`);
  lines.push("");
  lines.push("## Executive Summary");
  lines.push("| Metric | Value |");
  lines.push("| --- | ---: |");
  lines.push(`| Ending NAV | ${fmtMoneyVal(r.navGbp, ccy)} |`);
  lines.push(`| Weekly Return | ${fmtOptPct(r.weeklyReturnPct)} |`);
  lines.push(`| Weekly P&L | ${fmtMoneyVal(r.pnl.totalPnlGbp, ccy)} |`);
  lines.push(`| Benchmark (${escapeMdCell(r.benchmarkSymbol)}) | ${fmtOptPct(r.benchmarkReturnPct)} |`);
  lines.push(`| Active Return | ${fmtOptPct(r.activeReturnPct)} |`);
  lines.push(`| Current Sharpe | ${fmtOptNum(r.currentSharpe)} |`);
  lines.push(`| Current Alpha (Ann.) | ${fmtOptPct(r.currentAlphaAnnPct)} |`);
  lines.push(`| Current Drawdown | ${fmtOptPct(r.currentDrawdownPct, false)} |`);
  lines.push(`| Gross / Net Exposure | ${fmtOptPct(r.grossExposurePct, false)} / ${fmtOptPct(r.netExposurePct)} |`);
  lines.push("");
  lines.push("## P&L Decomposition");
  lines.push(`- Local Return P&L: ${fmtMoneyVal(r.pnl.localPnlGbp, ccy)}`);
  lines.push(`- FX Translation P&L: ${fmtMoneyVal(r.pnl.fxPnlGbp, ccy)}`);
  lines.push(`- Cross Term P&L: ${fmtMoneyVal(r.pnl.crossPnlGbp, ccy)}`);
  if (r.pnl.marketPnlGbp !== null) {
    lines.push(`- Factor Drivers — Market: ${fmtMoneyVal(r.pnl.marketPnlGbp, ccy)} · Industry: ${fmtMoneyVal(r.pnl.industryPnlGbp ?? 0, ccy)} · Macro: ${fmtMoneyVal(r.pnl.macroPnlGbp ?? 0, ccy)} · Selection Alpha: ${fmtMoneyVal(r.pnl.alphaPnlGbp ?? 0, ccy)}`);
  }
  lines.push("");
  lines.push(`## Trades Executed (${r.activity.tradeCount} · Turnover ${r.activity.turnoverPctNav.toFixed(1)}% NAV)`);
  if (r.trades.length === 0) {
    lines.push("_No trades executed during this period._");
  } else {
    lines.push(`| Date | Side | Ticker | Qty | Price | FX | Notional (${ccy}) | Fees (${ccy}) | Note |`);
    lines.push("| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |");
    for (const t of r.trades) {
      lines.push(`| ${t.tradeDate} | ${t.side} | ${escapeMdCell(t.symbol)} | ${t.quantity} | ${t.priceLocal.toFixed(2)} ${t.currency} | ${t.fxToGbp.toFixed(4)} | ${fmtMoneyVal(t.notionalGbp, ccy)} | ${fmtMoneyVal(t.feesGbp, ccy)} | ${escapeMdCell(t.note ?? "")} |`);
    }
  }
  lines.push("");
  if (r.movers.length > 0) {
    lines.push("## Weekly Movers");
    lines.push(`| Ticker | Side | Weight | Move % | Local P&L | FX P&L | Total P&L (${ccy}) | bps |`);
    lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const m of r.movers) {
      const bps = m.contribBps !== null ? `${m.contribBps >= 0 ? "+" : ""}${m.contribBps.toFixed(1)}` : "—";
      lines.push(`| ${escapeMdCell(m.symbol)} | ${m.side} | ${fmtOptPct(m.weightNavPct, false)} | ${fmtOptPct(m.periodMovePct)} | ${fmtMoneyVal(m.localPnlGbp, ccy)} | ${fmtMoneyVal(m.fxPnlGbp, ccy)} | ${fmtMoneyVal(m.periodPnlGbp, ccy)} | ${bps} |`);
    }
    lines.push("");
  }
  if (r.commentaryText) {
    lines.push("## PM Commentary");
    lines.push(r.commentaryText);
    lines.push("");
  }
  return lines.join("\n");
}
