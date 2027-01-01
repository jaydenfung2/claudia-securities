import type { Bar, FxRate, Quote, Trade } from "@shared/api";
import { gramSchmidtOrthogonalise, ols, variance } from "@shared/math/linalg";
import { buildHistoricalPortfolioCurve, effectiveBookedTrades } from "@shared/portfolio/valuation";
import { decomposeHoldingPnl, fixedFxToGbp, gbpPerUnitFromPair } from "@features/analytics/pnl/pnlMath";
import {
  buildOrthogonalFactorReturns,
  computeFactorModel,
  RATE_TENORS,
  resolveSectorEtf,
  runOrthogonalFactorRegression,
  SECTOR_ETF_NAMES,
  toInvertedYieldChangeMap,
  toReturnMap,
  type FactorKind,
  type MacroFactorKey,
  type MarketProxy,
} from "@features/analytics/risk/factorMath";
import type { DailyClosePoint, RiskPositionInput } from "@features/analytics/risk/types";

export const FACTOR_ATTR_PERIODS = ["1W", "1M", "3M", "6M", "YTD", "1Y", "SI", "CUSTOM"] as const;
export type FactorAttrPeriod = (typeof FACTOR_ATTR_PERIODS)[number];

export interface FactorAttrTradeReplay {
  trades: readonly Trade[];
  posBarsBySecId: Readonly<Record<string, readonly Bar[]>>;
  fxBarsByCcy: Readonly<Record<string, { pair: string; bars: readonly Bar[] }>>;
  quotes?: Readonly<Record<string, Quote>>;
  liveFx?: Readonly<Record<string, FxRate>>;
  sectorBySymbol: Readonly<Record<string, string | null | undefined>>;
  industryBySymbol?: Readonly<Record<string, string | null | undefined>>;
  startingCapital: string | number;
  baseCurrency?: string;
  inceptionDateIso?: string | null;
  refDateIso?: string;
}

export interface FactorAttrInput {
  positions: RiskPositionInput[];
  positionSeries: Record<string, DailyClosePoint[]>;
  factorSeries: Record<string, DailyClosePoint[]>;
  navGbp: number;
  marketProxy?: MarketProxy;
  enabledMacros?: readonly MacroFactorKey[];
  period?: FactorAttrPeriod;
  customFrom?: string;
  customTo?: string;
  /** Minimum trailing estimation window (trading days) ending at `toDate` for regression betas. */
  estimationLookbackDays?: number;
  /** Optional trade replay input for exact day-by-day holdings-aware attribution. */
  tradeReplay?: FactorAttrTradeReplay;
}

export interface FactorAttributionRow {
  key: string;
  label: string;
  shortLabel: string;
  kind: "market" | "industry" | "macro" | "fx" | "alpha";
  sourceLabel: string;
  beta: number | null;
  factorReturnPct: number | null;
  contribPct: number;
  contribBps: number;
  shareOfTotalPct: number | null;
}

export interface StockAttributionRow {
  symbol: string;
  name: string;
  sector: string | null;
  sectorEtf: string;
  weightPct: number;
  marketValueGbp: number;
  observations: number;
  estimationObs: number;
  heldDays: number;
  closed: boolean;
  entryDate: string | null;
  entryPrice: number | null;
  periodReturnPct: number;
  marketContribPct: number;
  industryContribPct: number;
  macroContribPct: number;
  factorContribPct: number;
  alphaPct: number;
  totalImpactBps: number;
  factorImpactBps: number;
  alphaImpactBps: number;
  marketBeta: number | null;
  industryBeta: number | null;
  r2: number | null;
}

export interface CumulativeAttrPoint {
  date: string;
  totalPct: number;
  marketPct: number;
  industryPct: number;
  macroPct: number;
  fxPct?: number;
  alphaPct: number;
}

export interface FactorCumulativePoint {
  date: string;
  contribPct: number;
  factorRetPct: number | null;
}

export interface FactorAttributionResult {
  period: FactorAttrPeriod;
  fromDate: string | null;
  toDate: string | null;
  estimationStartDate: string | null;
  estimationEndDate: string | null;
  estimationObs: number;
  periodObs: number;
  marketProxy: MarketProxy;
  ratesSource: "TLT" | "^TNX" | null;
  unavailableMacros: MacroFactorKey[];
  totalReturnPct: number;
  totalReturnBps: number;
  marketContribPct: number;
  marketContribBps: number;
  industryContribPct: number;
  industryContribBps: number;
  macroContribPct: number;
  macroContribBps: number;
  fxContribPct: number;
  fxContribBps: number;
  factorContribPct: number;
  factorContribBps: number;
  alphaPct: number;
  alphaBps: number;
  r2: number | null;
  maxOffDiagCorr: number;
  linked: "carino" | "arithmetic";
  factorRows: FactorAttributionRow[];
  industryRows: FactorAttributionRow[];
  macroRows: FactorAttributionRow[];
  cumulativeSeries: CumulativeAttrPoint[];
  factorCumulativeByKey: Record<string, FactorCumulativePoint[]>;
  stocks: StockAttributionRow[];
}

function intersectDates(maps: readonly Map<string, number>[]): string[] {
  if (maps.length === 0) return [];
  const first = maps[0]!;
  const out: string[] = [];
  for (const d of first.keys()) {
    let ok = true;
    for (let i = 1; i < maps.length; i++) {
      if (!maps[i]!.has(d)) {
        ok = false;
        break;
      }
    }
    if (ok) out.push(d);
  }
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

function compoundReturn(returns: readonly number[]): number {
  let prod = 1;
  for (let i = 0; i < returns.length; i++) {
    const r = returns[i] ?? 0;
    if (!Number.isFinite(r) || r <= -0.999999) return returns.reduce((s, x) => s + x, 0);
    prod *= 1 + r;
  }
  return prod - 1;
}

/**
 * Resolves calendar `[fromDate, toDate]` bounds from a period preset or custom date inputs.
 */
export function resolvePeriodRange(
  period: FactorAttrPeriod,
  latestDate: string,
  customFrom?: string,
  customTo?: string,
  inceptionDateIso?: string | null,
): { fromDate: string; toDate: string } {
  const safeTo = period === "CUSTOM" && customTo && /^\d{4}-\d{2}-\d{2}$/.test(customTo)
    ? customTo
    : latestDate;

  if (period === "CUSTOM" && customFrom && /^\d{4}-\d{2}-\d{2}$/.test(customFrom)) {
    return customFrom <= safeTo
      ? { fromDate: customFrom, toDate: safeTo }
      : { fromDate: safeTo, toDate: customFrom };
  }

  if (period === "SI") {
    const start = inceptionDateIso && /^\d{4}-\d{2}-\d{2}$/.test(inceptionDateIso)
      ? inceptionDateIso
      : "1900-01-01";
    return start <= safeTo ? { fromDate: start, toDate: safeTo } : { fromDate: safeTo, toDate: start };
  }

  const ms = Date.parse(`${safeTo}T00:00:00Z`);
  if (!Number.isFinite(ms)) return { fromDate: safeTo, toDate: safeTo };
  const dt = new Date(ms);

  if (period === "YTD") {
    return { fromDate: `${dt.getUTCFullYear()}-01-01`, toDate: safeTo };
  }

  const days =
    period === "1W" ? 7
      : period === "1M" ? 30
        : period === "3M" ? 91
          : period === "6M" ? 182
            : 365;
  const fromDate = new Date(ms - days * 86_400_000).toISOString().slice(0, 10);
  return { fromDate, toDate: safeTo };
}

/**
 * Exact Carino logarithmic linking for multi-period factor return attribution.
 * Guarantees: `sum(factorContribsPct) + alphaPct === totalReturnPct` to machine precision.
 */
export function carinoLink(
  dailyTotalReturns: readonly number[],
  dailyFactorContribs: readonly (readonly number[])[],
): {
  totalReturnPct: number;
  factorContribsPct: number[];
  alphaPct: number;
  linked: "carino" | "arithmetic";
} {
  const tCount = dailyTotalReturns.length;
  const fCount = dailyFactorContribs.length;
  if (tCount === 0) {
    return {
      totalReturnPct: 0,
      factorContribsPct: new Array<number>(fCount).fill(0),
      alphaPct: 0,
      linked: "carino",
    };
  }

  let canLink = true;
  let compoundProd = 1;
  for (let t = 0; t < tCount; t++) {
    const r = dailyTotalReturns[t] ?? 0;
    if (!Number.isFinite(r) || r <= -0.999999) {
      canLink = false;
      break;
    }
    compoundProd *= 1 + r;
  }

  if (!canLink) {
    let totalSum = 0;
    const fSums = new Array<number>(fCount).fill(0);
    let alphaSum = 0;
    for (let t = 0; t < tCount; t++) {
      const r = dailyTotalReturns[t] ?? 0;
      totalSum += r;
      let sumF = 0;
      for (let k = 0; k < fCount; k++) {
        const c = dailyFactorContribs[k]?.[t] ?? 0;
        fSums[k]! += c;
        sumF += c;
      }
      alphaSum += r - sumF;
    }
    return {
      totalReturnPct: totalSum * 100,
      factorContribsPct: fSums.map((v) => v * 100),
      alphaPct: alphaSum * 100,
      linked: "arithmetic",
    };
  }

  const totalReturn = compoundProd - 1;
  const bigK = Math.abs(totalReturn) < 1e-10 ? 1 : Math.log1p(totalReturn) / totalReturn;
  const fSums = new Array<number>(fCount).fill(0);
  let alphaSum = 0;

  for (let t = 0; t < tCount; t++) {
    const r = dailyTotalReturns[t] ?? 0;
    const kt = Math.abs(r) < 1e-10 ? 1 : Math.log1p(r) / r;
    const weight = kt / bigK;
    let sumF = 0;
    for (let k = 0; k < fCount; k++) {
      const c = dailyFactorContribs[k]?.[t] ?? 0;
      fSums[k]! += weight * c;
      sumF += c;
    }
    alphaSum += weight * (r - sumF);
  }

  return {
    totalReturnPct: totalReturn * 100,
    factorContribsPct: fSums.map((v) => v * 100),
    alphaPct: alphaSum * 100,
    linked: "carino",
  };
}

function filterSeriesUpTo(
  seriesMap: Record<string, DailyClosePoint[]>,
  toDate: string,
): Record<string, DailyClosePoint[]> {
  const out: Record<string, DailyClosePoint[]> = {};
  for (const [k, pts] of Object.entries(seriesMap)) {
    const filtered = pts.filter((p) => p.date <= toDate);
    if (filtered.length > 0) out[k] = filtered;
  }
  return out;
}

function buildStockMacroMaps(
  factorSeries: Record<string, DailyClosePoint[]>,
  enabledMacros: readonly MacroFactorKey[],
): { maps: Map<string, number>[]; kinds: FactorKind[] } {
  const maps: Map<string, number>[] = [];
  const kinds: FactorKind[] = [];
  for (const key of enabledMacros) {
    if (key === "rates") {
      let added = false;
      for (const tenor of RATE_TENORS) {
        const m = toReturnMap(factorSeries[tenor.etf]);
        if (m.size >= 10) {
          maps.push(m);
          kinds.push("macro");
          added = true;
        }
      }
      if (!added) {
        const tnx = toInvertedYieldChangeMap(factorSeries["^TNX"]);
        if (tnx.size >= 10) {
          maps.push(tnx);
          kinds.push("macro");
        }
      }
    } else if (key === "usd") {
      const dxy = toReturnMap(factorSeries["DX-Y.NYB"]);
      if (dxy.size >= 10) {
        maps.push(dxy);
        kinds.push("macro");
      }
    } else if (key === "credit") {
      const hyg = toReturnMap(factorSeries["HYG"]);
      const lqd = toReturnMap(factorSeries["LQD"]);
      const common = intersectDates([hyg, lqd]);
      if (common.length >= 10) {
        const diff = new Map<string, number>();
        for (const d of common) diff.set(d, (hyg.get(d) ?? 0) - (lqd.get(d) ?? 0));
        maps.push(diff);
        kinds.push("macro");
      }
    }
  }
  return { maps, kinds };
}

function findLatestDate(
  marketProxy: MarketProxy,
  factorSeries: Record<string, DailyClosePoint[]>,
  positionSeries: Record<string, DailyClosePoint[]>,
): string | null {
  const mkt = factorSeries[marketProxy];
  if (mkt && mkt.length > 0) {
    return mkt[mkt.length - 1]!.date;
  }
  let latest: string | null = null;
  for (const pts of Object.values(positionSeries)) {
    if (pts.length > 0) {
      const last = pts[pts.length - 1]!.date;
      if (!latest || last > latest) latest = last;
    }
  }
  return latest;
}

function emptyAttrResult(
  period: FactorAttrPeriod,
  marketProxy: MarketProxy,
  overrides: Partial<FactorAttributionResult> = {},
): FactorAttributionResult {
  return {
    period,
    fromDate: null,
    toDate: null,
    estimationStartDate: null,
    estimationEndDate: null,
    estimationObs: 0,
    periodObs: 0,
    marketProxy,
    ratesSource: null,
    unavailableMacros: [],
    totalReturnPct: 0,
    totalReturnBps: 0,
    marketContribPct: 0,
    marketContribBps: 0,
    industryContribPct: 0,
    industryContribBps: 0,
    macroContribPct: 0,
    macroContribBps: 0,
    fxContribPct: 0,
    fxContribBps: 0,
    factorContribPct: 0,
    factorContribBps: 0,
    alphaPct: 0,
    alphaBps: 0,
    r2: null,
    maxOffDiagCorr: 0,
    linked: "carino",
    factorRows: [],
    industryRows: [],
    macroRows: [],
    cumulativeSeries: [],
    factorCumulativeByKey: {},
    stocks: [],
    ...overrides,
  };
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

function resolveTradeFx(t: Trade, currency: string, fallbackFx: number): number {
  const fixed = fixedFxToGbp(currency);
  if (fixed !== null) return fixed;
  const tfx = t.fxRate ? Number(t.fxRate) : NaN;
  if (Number.isFinite(tfx) && tfx > 0) return tfx;
  return fallbackFx > 0 ? fallbackFx : 1;
}

function buildDetailedMacroFactorDefs(
  factorSeries: Readonly<Record<string, readonly DailyClosePoint[]>>,
  enabledMacros: readonly MacroFactorKey[],
): {
  defs: Array<{ key: string; label: string; shortLabel: string; sourceLabel: string; map: Map<string, number> }>;
  unavailable: MacroFactorKey[];
  ratesSource: "TLT" | "^TNX" | null;
} {
  const defs: Array<{ key: string; label: string; shortLabel: string; sourceLabel: string; map: Map<string, number> }> = [];
  const unavailable: MacroFactorKey[] = [];
  let ratesSource: "TLT" | "^TNX" | null = null;

  for (const key of enabledMacros) {
    if (key === "rates") {
      let addedTenor = false;
      for (const tenor of RATE_TENORS) {
        const m = toReturnMap(factorSeries[tenor.etf]);
        if (m.size >= 10) {
          addedTenor = true;
          defs.push({
            key: tenor.key,
            label: `${tenor.shortLabel} ⊥ Prior`,
            shortLabel: tenor.shortLabel,
            sourceLabel: tenor.etf,
            map: m,
          });
        }
      }
      if (addedTenor) {
        ratesSource = "TLT";
      } else {
        const tnx = toInvertedYieldChangeMap(factorSeries["^TNX"]);
        if (tnx.size >= 10) {
          ratesSource = "^TNX";
          defs.push({
            key: "rates",
            label: "Rates ⊥ Prior",
            shortLabel: "Rates",
            sourceLabel: "−Δ^TNX",
            map: tnx,
          });
        } else {
          unavailable.push("rates");
        }
      }
    } else if (key === "usd") {
      const dxy = toReturnMap(factorSeries["DX-Y.NYB"]);
      if (dxy.size >= 10) {
        defs.push({
          key: "usd",
          label: "USD ⊥ Prior",
          shortLabel: "USD",
          sourceLabel: "DX-Y.NYB",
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
        defs.push({
          key: "credit",
          label: "Credit ⊥ Prior",
          shortLabel: "Credit",
          sourceLabel: "HYG−LQD",
          map: diff,
        });
      } else {
        unavailable.push("credit");
      }
    }
  }
  return { defs, unavailable, ratesSource };
}

function computeTradeReplayedFactorAttribution(input: FactorAttrInput): FactorAttributionResult {
  const replay = input.tradeReplay!;
  const {
    factorSeries,
    navGbp,
    marketProxy = "SPY",
    enabledMacros = ["rates", "usd", "credit"],
    period = "3M",
    customFrom,
    customTo,
    estimationLookbackDays = 252,
  } = input;

  const booked = effectiveBookedTrades(replay.trades).filter((t) => t.exchange.trim().toUpperCase() !== "CASH");
  if (booked.length === 0) return emptyAttrResult(period, marketProxy);

  const secMeta = new Map<
    string,
    { securityId: string; symbol: string; name: string; currency: string; sector: string | null; industry: string | null; trades: Trade[] }
  >();
  let earliestTradeDate: string | null = null;
  for (const t of booked) {
    if (!earliestTradeDate || t.tradeDate < earliestTradeDate) earliestTradeDate = t.tradeDate;
    const sym = t.symbol.trim().toUpperCase();
    const existing = secMeta.get(t.securityId);
    if (existing) existing.trades.push(t);
    else {
      secMeta.set(t.securityId, {
        securityId: t.securityId,
        symbol: sym,
        name: t.name,
        currency: t.currency.trim().toUpperCase(),
        sector: replay.sectorBySymbol[sym] ?? null,
        industry: replay.industryBySymbol?.[sym] ?? null,
        trades: [t],
      });
    }
  }

  const cleanPosBars: Record<string, Bar[]> = {};
  const allDateSet = new Set<string>();
  for (const [secId, bars] of Object.entries(replay.posBarsBySecId)) {
    const clean = bars
      .filter((b) => Number.isFinite(b.close) && b.close > 0)
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date));
    cleanPosBars[secId] = clean;
    for (const b of clean) allDateSet.add(b.date);
  }
  const cleanFxBars: Record<string, { pair: string; bars: Bar[] }> = {};
  const fxBarsGbpPerUnit: Record<string, Bar[]> = {};
  for (const [ccy, entry] of Object.entries(replay.fxBarsByCcy)) {
    const upper = ccy.toUpperCase();
    const sorted = entry.bars
      .filter((b) => Number.isFinite(b.close) && b.close > 0)
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date));
    cleanFxBars[upper] = { pair: entry.pair, bars: sorted };
    const converted: Bar[] = [];
    for (const b of sorted) {
      const rate = gbpPerUnitFromPair(entry.pair, b.close);
      if (rate !== null && rate > 0) converted.push({ ...b, open: rate, high: rate, low: rate, close: rate });
    }
    if (converted.length > 0) fxBarsGbpPerUnit[upper] = converted;
  }
  for (const pt of factorSeries[marketProxy] ?? []) allDateSet.add(pt.date);

  const sortedAll = [...allDateSet].sort();
  if (sortedAll.length === 0) return emptyAttrResult(period, marketProxy);

  const marketPtsAll = factorSeries[marketProxy] ?? [];
  const latestDataDate = marketPtsAll.length > 0 ? marketPtsAll[marketPtsAll.length - 1]!.date : sortedAll[sortedAll.length - 1]!;
  const effectiveInception = replay.inceptionDateIso ?? earliestTradeDate;
  const { fromDate, toDate } = resolvePeriodRange(period, latestDataDate, customFrom, customTo, effectiveInception);
  const isLiveEnd = !replay.refDateIso || toDate >= replay.refDateIso;

  const usableDates = sortedAll.filter((d) => d <= toDate);
  if (usableDates.length === 0) {
    return emptyAttrResult(period, marketProxy, { fromDate, toDate });
  }
  const windowDates = usableDates.filter((d) => d >= fromDate && d <= toDate);
  if (windowDates.length === 0) {
    return emptyAttrResult(period, marketProxy, { fromDate, toDate });
  }
  const firstWinDate = windowDates[0]!;
  const lastWinDate = windowDates[windowDates.length - 1]!;
  const firstIdx = usableDates.indexOf(firstWinDate);
  const anchorPrevDate = firstIdx > 0 ? usableDates[firstIdx - 1]! : null;

  // Build daily opening NAV series via buildHistoricalPortfolioCurve (strictly historical when !isLiveEnd).
  const curveDates = anchorPrevDate ? [anchorPrevDate, ...windowDates] : [...windowDates];
  const startingCap = Number(replay.startingCapital) || 10_000;
  const curve = buildHistoricalPortfolioCurve({
    startingCapital: startingCap,
    baseCurrency: replay.baseCurrency ?? "GBP",
    inceptionDate: effectiveInception,
    trades: replay.trades,
    dates: curveDates,
    posBarsBySecId: cleanPosBars,
    fxBarsByCcy: fxBarsGbpPerUnit,
    liveFx: isLiveEnd ? (replay.liveFx ? { ...replay.liveFx } : undefined) : undefined,
  });
  const navAtDate = new Map<string, number>();
  for (const pt of curve) navAtDate.set(pt.date, pt.navGbp);
  const navBeforeDay = new Map<string, number>();
  for (let i = 0; i < windowDates.length; i++) {
    const d = windowDates[i]!;
    const prevD = i === 0 ? anchorPrevDate : windowDates[i - 1]!;
    const v = (prevD ? navAtDate.get(prevD) : undefined) ?? startingCap;
    navBeforeDay.set(d, v > 1e-6 ? v : (navGbp > 1e-6 ? navGbp : startingCap));
  }

  const fxRateAt = (ccy: string, date: string, isLastDay: boolean): number => {
    const upper = ccy.toUpperCase();
    const fixed = fixedFxToGbp(upper);
    if (fixed !== null) return fixed;
    if (isLastDay && isLiveEnd && replay.liveFx?.[upper]) {
      const n = Number(replay.liveFx[upper]!.rate);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const entry = cleanFxBars[upper];
    if (entry) {
      const bar = lastBarAtOrBefore(entry.bars, date);
      if (bar) {
        const rate = gbpPerUnitFromPair(entry.pair, bar.close);
        if (rate !== null && rate > 0) return rate;
      }
    }
    const live = isLiveEnd && replay.liveFx?.[upper] ? Number(replay.liveFx[upper]!.rate) : NaN;
    return Number.isFinite(live) && live > 0 ? live : 1;
  };

  const priceAt = (secId: string, date: string, fallbackPx: number, isLastDay: boolean): number => {
    if (isLastDay && isLiveEnd && replay.quotes?.[secId]) {
      const n = Number(replay.quotes[secId]!.price);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const bar = lastBarAtOrBefore(cleanPosBars[secId], date);
    if (bar && bar.close > 0) return bar.close;
    return fallbackPx > 0 ? fallbackPx : 1;
  };

  interface SecDayRecord {
    dateIdx: number;
    date: string;
    carryExpGbp: number;
    capitalBaseGbp: number;
    dayLocalGbp: number;
    dayFxGbp: number;
    dayCrossGbp: number;
    dayTotalGbp: number;
    navPrev: number;
  }

  interface SecReplay {
    securityId: string;
    symbol: string;
    name: string;
    sector: string | null;
    sectorEtf: string;
    endQty: number;
    endMvGbp: number;
    closed: boolean;
    entryDate: string | null;
    entryPrice: number | null;
    sumAbsExpGbp: number;
    days: SecDayRecord[];
  }

  const replays: SecReplay[] = [];
  for (const meta of secMeta.values()) {
    const etf = resolveSectorEtf(meta.sector, meta.industry);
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

    let entryDate: string | null = null;
    let entryNotional = 0;
    let entryShares = 0;
    let sumAbsExpGbp = 0;
    let endMvGbp = 0;
    const days: SecDayRecord[] = [];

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

      const pPrev = prevDate ? priceAt(meta.securityId, prevDate, lastTradePx, false) : (lastTradePx || priceAt(meta.securityId, d, 0, isLastDay));
      const fxPrev = prevDate ? fxRateAt(meta.currency, prevDate, false) : lastTradeFx;
      const pCur = priceAt(meta.securityId, d, pPrev, isLastDay);
      const fxCur = fxRateAt(meta.currency, d, isLastDay);

      let qCarry = qty;
      let dayLocal = 0;
      let dayFx = 0;
      let dayCross = 0;
      let openedNotionalGbp = 0;

      for (const t of dayTrades) {
        const tQty = Number(t.quantity) || 0;
        const dq = (t.side === "buy" || t.side === "cover" ? 1 : -1) * tQty;
        const pTr = Number(t.price) || pCur;
        const fxTr = resolveTradeFx(t, meta.currency, fxCur);
        lastTradePx = pTr;
        lastTradeFx = fxTr;

        const openSign = Math.abs(qCarry) <= EPS ? 0 : qCarry > 0 ? 1 : -1;
        const deltaSign = dq > 0 ? 1 : -1;

        if (Math.abs(qty) <= EPS && tQty > 0) {
          if (entryDate === null) entryDate = t.tradeDate;
          entryNotional += tQty * pTr;
          entryShares += tQty;
        } else if (entryDate !== null && t.tradeDate === entryDate && openSign === deltaSign) {
          entryNotional += tQty * pTr;
          entryShares += tQty;
        }

        if (openSign !== 0 && openSign !== deltaSign) {
          const closing = Math.min(Math.abs(dq), Math.abs(qCarry));
          const signedClosed = openSign * closing;
          const legClose = decomposeHoldingPnl(signedClosed, pPrev, pTr, fxPrev, fxTr);
          dayLocal += legClose.localPnlGbp;
          dayFx += legClose.fxPnlGbp;
          dayCross += legClose.crossPnlGbp;
          qCarry -= signedClosed;

          const rem = Math.abs(dq) - closing;
          if (rem > EPS) {
            if (entryDate === null) {
              entryDate = t.tradeDate;
              entryNotional = rem * pTr;
              entryShares = rem;
            }
            openedNotionalGbp += rem * pTr * fxTr;
            const legOpen = decomposeHoldingPnl(deltaSign * rem, pTr, pCur, fxTr, fxCur);
            dayLocal += legOpen.localPnlGbp;
            dayFx += legOpen.fxPnlGbp;
            dayCross += legOpen.crossPnlGbp;
          }
        } else {
          openedNotionalGbp += Math.abs(dq) * pTr * fxTr;
          const legOpen = decomposeHoldingPnl(dq, pTr, pCur, fxTr, fxCur);
          dayLocal += legOpen.localPnlGbp;
          dayFx += legOpen.fxPnlGbp;
          dayCross += legOpen.crossPnlGbp;
        }
        qty += dq;
        if (Math.abs(qty) <= EPS) qty = 0;
      }

      if (Math.abs(qCarry) > EPS) {
        const legCarry = decomposeHoldingPnl(qCarry, pPrev, pCur, fxPrev, fxCur);
        dayLocal += legCarry.localPnlGbp;
        dayFx += legCarry.fxPnlGbp;
        dayCross += legCarry.crossPnlGbp;
      }

      const carryExpGbp = qCarry * pPrev * fxPrev;
      const capitalBaseGbp = Math.abs(carryExpGbp) > EPS ? Math.abs(carryExpGbp) : openedNotionalGbp;
      sumAbsExpGbp += Math.abs(carryExpGbp) > EPS ? Math.abs(carryExpGbp) : Math.abs(qty * pCur * fxCur);
      endMvGbp = qty * pCur * fxCur;

      days.push({
        dateIdx: i,
        date: d,
        carryExpGbp,
        capitalBaseGbp,
        dayLocalGbp: dayLocal,
        dayFxGbp: dayFx,
        dayCrossGbp: dayCross,
        dayTotalGbp: dayLocal + dayFx + dayCross,
        navPrev: navBeforeDay.get(d) ?? startingCap,
      });

      prevDate = d;
    }

    if (days.length === 0) continue;
    replays.push({
      securityId: meta.securityId,
      symbol: meta.symbol,
      name: meta.name,
      sector: meta.sector,
      sectorEtf: etf,
      endQty: qty,
      endMvGbp,
      closed: Math.abs(qty) <= EPS,
      entryDate,
      entryPrice: entryShares > EPS ? entryNotional / entryShares : null,
      sumAbsExpGbp,
      days,
    });
  }

  if (replays.length === 0) {
    return emptyAttrResult(period, marketProxy, { fromDate: firstWinDate, toDate: lastWinDate });
  }

  // Clip factor series up to lastWinDate and construct a single unified orthogonal basis.
  const clippedFactorSeries: Record<string, DailyClosePoint[]> = {};
  for (const [k, pts] of Object.entries(factorSeries)) {
    const filtered = pts.filter((p) => p.date <= lastWinDate);
    if (filtered.length > 0) clippedFactorSeries[k.toUpperCase()] = filtered;
  }

  const marketMap = toReturnMap(clippedFactorSeries[marketProxy]);
  const { defs: macroDefs, unavailable: unavailableMacros, ratesSource } = buildDetailedMacroFactorDefs(
    clippedFactorSeries,
    enabledMacros,
  );

  // Order distinct active sector ETFs by cumulative absolute exposure descending.
  const etfExpTotals = new Map<string, number>();
  for (const r of replays) {
    etfExpTotals.set(r.sectorEtf, (etfExpTotals.get(r.sectorEtf) ?? 0) + r.sumAbsExpGbp);
  }
  const activeEtfs = [...etfExpTotals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([etf]) => etf)
    .filter((etf) => etf !== marketProxy && toReturnMap(clippedFactorSeries[etf]).size >= 10);

  interface BasisFactor {
    key: string;
    label: string;
    shortLabel: string;
    kind: FactorKind;
    sourceLabel: string;
    etf?: string;
    map: Map<string, number>;
  }

  const basisDefs: BasisFactor[] = [];
  if (marketMap.size >= 10) {
    basisDefs.push({
      key: "market",
      label: `Market (${marketProxy})`,
      shortLabel: `Mkt ${marketProxy}`,
      kind: "market",
      sourceLabel: marketProxy,
      map: marketMap,
    });
  }
  for (const etf of activeEtfs) {
    basisDefs.push({
      key: `ind_${etf.toLowerCase()}`,
      label: `${SECTOR_ETF_NAMES[etf] ?? etf} (${etf}) ⊥ Prior`,
      shortLabel: etf,
      kind: "industry",
      sourceLabel: etf,
      etf,
      map: toReturnMap(clippedFactorSeries[etf]),
    });
  }
  for (const m of macroDefs) {
    basisDefs.push({
      key: m.key,
      label: m.label,
      shortLabel: m.shortLabel,
      kind: "macro",
      sourceLabel: m.sourceLabel,
      map: m.map,
    });
  }

  const estLookback = Math.max(estimationLookbackDays, windowDates.length + 10);
  const estDates = basisDefs.length > 0 ? intersectDates(basisDefs.map((b) => b.map)).slice(-estLookback) : [];
  let maxOffDiagCorr = 0;
  const orthoMaps: Map<string, number>[] = [];

  if (estDates.length > basisDefs.length + 2 && basisDefs.length > 0) {
    const rawFactors = basisDefs.map((b) => estDates.map((d) => b.map.get(d) ?? 0));
    const ortho = gramSchmidtOrthogonalise(rawFactors);
    const factorPortfolioReturns = buildOrthogonalFactorReturns(rawFactors, ortho.loadings);
    for (let i = 0; i < ortho.correlations.length; i++) {
      for (let j = i + 1; j < ortho.correlations.length; j++) {
        const c = Math.abs(ortho.correlations[i]?.[j] ?? 0);
        if (c > maxOffDiagCorr) maxOffDiagCorr = c;
      }
    }
    for (let k = 0; k < basisDefs.length; k++) {
      const m = new Map<string, number>();
      const arr = factorPortfolioReturns[k]!;
      for (let t = 0; t < estDates.length; t++) m.set(estDates[t]!, arr[t] ?? 0);
      orthoMaps.push(m);
    }
  }

  // Fit per-security OLS betas onto the unified orthogonal basis: [Market, ownSectorEtf, ...macros].
  const macroIndices: number[] = [];
  basisDefs.forEach((b, idx) => {
    if (b.kind === "macro") macroIndices.push(idx);
  });

  const secBetas = new Map<string, { betas: number[]; r2: number | null; estObs: number; indIdx: number }>();
  const factorCount = basisDefs.length;

  for (const r of replays) {
    const fullBetas = new Array<number>(factorCount).fill(0);
    const indIdx = basisDefs.findIndex((b) => b.kind === "industry" && b.etf === r.sectorEtf);
    const chosenCols: number[] = [];
    if (factorCount > 0 && basisDefs[0]!.kind === "market") chosenCols.push(0);
    if (indIdx >= 0) chosenCols.push(indIdx);
    for (const mi of macroIndices) chosenCols.push(mi);

    if (orthoMaps.length === factorCount && chosenCols.length > 0) {
      const posPts: DailyClosePoint[] = (cleanPosBars[r.securityId] ?? [])
        .filter((b) => b.date <= lastWinDate)
        .map((b) => ({ date: b.date, close: b.close }));
      const posMap = toReturnMap(posPts);
      const aligned = estDates.filter((d) => posMap.has(d));
      if (aligned.length > chosenCols.length + 2) {
        const y = aligned.map((d) => posMap.get(d) ?? 0);
        const cols = chosenCols.map((ci) => aligned.map((d) => orthoMaps[ci]!.get(d) ?? 0));
        const activePos: number[] = [];
        for (let j = 0; j < cols.length; j++) {
          if (variance(cols[j]!, 1) > 1e-18) activePos.push(j);
        }
        if (activePos.length > 0) {
          const fit = ols(y, activePos.map((j) => cols[j]!), true);
          if (fit) {
            activePos.forEach((origPos, fitIdx) => {
              fullBetas[chosenCols[origPos]!] = fit.betas[fitIdx] ?? 0;
            });
            secBetas.set(r.securityId, { betas: fullBetas, r2: fit.r2, estObs: aligned.length, indIdx });
            continue;
          }
        }
      }
      secBetas.set(r.securityId, { betas: fullBetas, r2: null, estObs: aligned.length, indIdx });
    } else {
      secBetas.set(r.securityId, { betas: fullBetas, r2: null, estObs: 0, indIdx });
    }
  }

  // Daily portfolio returns, factor contributions, and FX+cross contributions.
  const tLen = windowDates.length;
  const pReturns = new Array<number>(tLen).fill(0);
  const dailyFactorContribs: number[][] = Array.from({ length: factorCount }, () => new Array<number>(tLen).fill(0));
  const dailyFxContribs = new Array<number>(tLen).fill(0);
  const dailyBetaSum = new Array<number>(factorCount).fill(0);
  const dailyActiveCount = new Array<number>(tLen).fill(0);
  const activeDayFlags = new Array<boolean>(tLen).fill(false);

  let anyNonZeroFx = false;
  for (const r of replays) {
    const betaInfo = secBetas.get(r.securityId)!;
    for (const dr of r.days) {
      const t = dr.dateIdx;
      const vPrev = dr.navPrev > 1e-6 ? dr.navPrev : startingCap;
      pReturns[t]! += dr.dayTotalGbp / vPrev;
      const fxSlice = (dr.dayFxGbp + dr.dayCrossGbp) / vPrev;
      dailyFxContribs[t]! += fxSlice;
      if (Math.abs(fxSlice) > 1e-10) anyNonZeroFx = true;
      activeDayFlags[t] = true;
      dailyActiveCount[t]! += 1;

      if (Math.abs(dr.carryExpGbp) > EPS && orthoMaps.length === factorCount) {
        const wCarry = dr.carryExpGbp / vPrev;
        for (let k = 0; k < factorCount; k++) {
          const beta = betaInfo.betas[k] ?? 0;
          dailyBetaSum[k]! += wCarry * beta;
          const fRet = orthoMaps[k]!.get(dr.date);
          if (fRet !== undefined) {
            dailyFactorContribs[k]![t]! += wCarry * beta * fRet;
          }
        }
      }
    }
  }

  // Filter strictly to active trading dates where at least one holding was carried or traded.
  const activeIdx: number[] = [];
  for (let t = 0; t < tLen; t++) {
    if (activeDayFlags[t]) activeIdx.push(t);
  }
  const activeDates = activeIdx.map((t) => windowDates[t]!);
  const activePRets = activeIdx.map((t) => pReturns[t]!);
  const activeFactorSeries = dailyFactorContribs.map((arr) => activeIdx.map((t) => arr[t]!));
  const activeFxSeries = activeIdx.map((t) => dailyFxContribs[t]!);

  const carinoInputs = anyNonZeroFx ? [...activeFactorSeries, activeFxSeries] : activeFactorSeries;
  const linkedRes = carinoLink(activePRets, carinoInputs);

  const totalReturnPct = linkedRes.totalReturnPct;
  const alphaPct = linkedRes.alphaPct;
  const linked = linkedRes.linked;
  const fxContribPct = anyNonZeroFx ? (linkedRes.factorContribsPct[factorCount] ?? 0) : 0;

  let marketContribPct = 0;
  let industryContribPct = 0;
  let macroContribPct = 0;

  const factorRows: FactorAttributionRow[] = [];
  const industryRows: FactorAttributionRow[] = [];
  const macroRows: FactorAttributionRow[] = [];
  const activeDayDenom = Math.max(1, activeIdx.length);

  for (let k = 0; k < factorCount; k++) {
    const bd = basisDefs[k]!;
    const fRets = orthoMaps.length === factorCount ? activeDates.map((d) => orthoMaps[k]!.get(d) ?? 0) : [];
    const factorRetPct = fRets.length > 0 ? compoundReturn(fRets) * 100 : null;
    const contribPct = linkedRes.factorContribsPct[k] ?? 0;
    const avgBeta = dailyBetaSum[k]! / activeDayDenom;

    if (bd.kind === "market") marketContribPct += contribPct;
    else if (bd.kind === "industry") industryContribPct += contribPct;
    else macroContribPct += contribPct;

    const row: FactorAttributionRow = {
      key: bd.key,
      label: bd.label,
      shortLabel: bd.shortLabel,
      kind: bd.kind,
      sourceLabel: bd.sourceLabel,
      beta: avgBeta,
      factorReturnPct: factorRetPct,
      contribPct,
      contribBps: contribPct * 100,
      shareOfTotalPct: Math.abs(totalReturnPct) > 1e-6 ? (contribPct / totalReturnPct) * 100 : null,
    };
    factorRows.push(row);
    if (bd.kind === "industry") industryRows.push(row);
    else if (bd.kind === "macro") macroRows.push(row);
  }

  if (anyNonZeroFx) {
    factorRows.push({
      key: "fx",
      label: "FX Translation & Cross Term",
      shortLabel: "FX",
      kind: "fx",
      sourceLabel: "FX",
      beta: null,
      factorReturnPct: null,
      contribPct: fxContribPct,
      contribBps: fxContribPct * 100,
      shareOfTotalPct: Math.abs(totalReturnPct) > 1e-6 ? (fxContribPct / totalReturnPct) * 100 : null,
    });
  }

  factorRows.push({
    key: "alpha",
    label: "Idiosyncratic / Selection Alpha",
    shortLabel: "Alpha",
    kind: "alpha",
    sourceLabel: "Residual",
    beta: null,
    factorReturnPct: null,
    contribPct: alphaPct,
    contribBps: alphaPct * 100,
    shareOfTotalPct: Math.abs(totalReturnPct) > 1e-6 ? (alphaPct / totalReturnPct) * 100 : null,
  });

  // Compute daily Carino weights + cumulative curves for overview AND every individual factor.
  const nAct = activePRets.length;
  const carinoWeights = new Array<number>(nAct).fill(1);
  let canLinkAll = true;
  let totalProdAll = 1;
  for (let i = 0; i < nAct; i++) {
    const r = activePRets[i]!;
    if (!Number.isFinite(r) || r <= -0.999999) {
      canLinkAll = false;
      break;
    }
    totalProdAll *= 1 + r;
  }
  if (canLinkAll) {
    const bigR = totalProdAll - 1;
    const bigK = Math.abs(bigR) < 1e-10 ? 1 : Math.log1p(bigR) / bigR;
    for (let i = 0; i < nAct; i++) {
      const r = activePRets[i]!;
      const kt = Math.abs(r) < 1e-10 ? 1 : Math.log1p(r) / r;
      carinoWeights[i] = kt / bigK;
    }
  }
  const weightByOrigIdx = new Map<number, number>();
  activeIdx.forEach((origT, pos) => weightByOrigIdx.set(origT, carinoWeights[pos]!));

  const cumulativeSeries: CumulativeAttrPoint[] = [];
  const factorCumulativeByKey: Record<string, FactorCumulativePoint[]> = {};
  for (const row of factorRows) factorCumulativeByKey[row.key] = [];

  const weightedF = new Float64Array(factorCount);
  const arithF = new Float64Array(factorCount);
  const factorProd = new Float64Array(factorCount).fill(1);
  let weightedFx = 0;
  let arithFx = 0;
  let weightedAlpha = 0;
  let arithAlpha = 0;
  let arithTotal = 0;
  let compoundProd = 1;
  let canStep = true;

  for (let i = 0; i < nAct; i++) {
    const d = activeDates[i]!;
    const r = activePRets[i]!;
    arithTotal += r;
    let sumF = 0;
    for (let k = 0; k < factorCount; k++) {
      const c = activeFactorSeries[k]![i]!;
      arithF[k]! += c;
      sumF += c;
      const fr = orthoMaps.length === factorCount ? (orthoMaps[k]!.get(d) ?? 0) : 0;
      factorProd[k] = factorProd[k]! * (1 + fr);
    }
    const fxC = anyNonZeroFx ? activeFxSeries[i]! : 0;
    arithFx += fxC;
    const alC = r - sumF - fxC;
    arithAlpha += alC;

    if (canStep) {
      if (!Number.isFinite(r) || r <= -0.999999) {
        canStep = false;
      } else {
        compoundProd *= 1 + r;
        const kt = Math.abs(r) < 1e-10 ? 1 : Math.log1p(r) / r;
        for (let k = 0; k < factorCount; k++) {
          weightedF[k]! += kt * activeFactorSeries[k]![i]!;
        }
        weightedFx += kt * fxC;
        weightedAlpha += kt * alC;
      }
    }

    const totalRetStep = canStep ? compoundProd - 1 : arithTotal;
    const scale = canStep
      ? 100 / (Math.abs(totalRetStep) < 1e-10 ? 1 : Math.log1p(totalRetStep) / totalRetStep)
      : 100;

    let mktP = 0;
    let indP = 0;
    let macP = 0;
    for (let k = 0; k < factorCount; k++) {
      const bd = basisDefs[k]!;
      const cPct = (canStep ? weightedF[k]! : arithF[k]!) * scale;
      if (bd.kind === "market") mktP += cPct;
      else if (bd.kind === "industry") indP += cPct;
      else macP += cPct;
      factorCumulativeByKey[bd.key]!.push({
        date: d,
        contribPct: cPct,
        factorRetPct: orthoMaps.length === factorCount ? (factorProd[k]! - 1) * 100 : null,
      });
    }
    const fxPctStep = anyNonZeroFx ? (canStep ? weightedFx : arithFx) * scale : 0;
    const alphaPctStep = (canStep ? weightedAlpha : arithAlpha) * scale;
    if (anyNonZeroFx) {
      factorCumulativeByKey["fx"]!.push({ date: d, contribPct: fxPctStep, factorRetPct: null });
    }
    factorCumulativeByKey["alpha"]!.push({ date: d, contribPct: alphaPctStep, factorRetPct: null });

    cumulativeSeries.push({
      date: d,
      totalPct: totalRetStep * 100,
      marketPct: mktP,
      industryPct: indP,
      macroPct: macP,
      fxPct: fxPctStep,
      alphaPct: alphaPctStep,
    });
  }

  // Portfolio R² over active days from systematic vs residual variance.
  let portR2: number | null = null;
  if (nAct >= 5) {
    const sysSeries = activePRets.map((_, i) => {
      let s = 0;
      for (let k = 0; k < factorCount; k++) s += activeFactorSeries[k]![i]!;
      return s;
    });
    const residSeries = activePRets.map((r, i) => r - sysSeries[i]! - (anyNonZeroFx ? activeFxSeries[i]! : 0));
    const localVar = variance(activePRets.map((r, i) => r - (anyNonZeroFx ? activeFxSeries[i]! : 0)), 1);
    const resVar = variance(residSeries, 1);
    if (localVar > 1e-18) portR2 = Math.max(0, Math.min(1, 1 - resVar / localVar));
  }

  // Per-stock attribution rows strictly across each security's held days.
  const stocks: StockAttributionRow[] = replays.map((r) => {
    const betaInfo = secBetas.get(r.securityId)!;
    const stockLocalRets: number[] = [];
    const sMkt: number[] = [];
    const sInd: number[] = [];
    const sMac: number[] = [];

    let totalImpactBps = 0;
    let factorImpactBps = 0;
    let alphaImpactBps = 0;

    for (const dr of r.days) {
      const wPort = weightByOrigIdx.get(dr.dateIdx) ?? 1;
      const vPrev = dr.navPrev > 1e-6 ? dr.navPrev : startingCap;
      const base = dr.capitalBaseGbp > EPS ? dr.capitalBaseGbp : 0;

      let dayMktGbp = 0;
      let dayIndGbp = 0;
      let dayMacGbp = 0;
      if (Math.abs(dr.carryExpGbp) > EPS && orthoMaps.length === factorCount) {
        for (let k = 0; k < factorCount; k++) {
          const fRet = orthoMaps[k]!.get(dr.date);
          if (fRet === undefined) continue;
          const contribGbp = dr.carryExpGbp * (betaInfo.betas[k] ?? 0) * fRet;
          const kind = basisDefs[k]!.kind;
          if (kind === "market") dayMktGbp += contribGbp;
          else if (kind === "industry") dayIndGbp += contribGbp;
          else dayMacGbp += contribGbp;
        }
      }
      const dayFacGbp = dayMktGbp + dayIndGbp + dayMacGbp;
      const dayAlphaGbp = dr.dayLocalGbp - dayFacGbp;

      totalImpactBps += wPort * (dr.dayTotalGbp / vPrev) * 10_000;
      factorImpactBps += wPort * (dayFacGbp / vPrev) * 10_000;
      alphaImpactBps += wPort * (dayAlphaGbp / vPrev) * 10_000;

      if (base > 0) {
        stockLocalRets.push(dr.dayLocalGbp / base);
        sMkt.push(dayMktGbp / base);
        sInd.push(dayIndGbp / base);
        sMac.push(dayMacGbp / base);
      }
    }

    const sLink = carinoLink(stockLocalRets, [sMkt, sInd, sMac]);
    const mktC = sLink.factorContribsPct[0] ?? 0;
    const indC = sLink.factorContribsPct[1] ?? 0;
    const macC = sLink.factorContribsPct[2] ?? 0;
    const factorC = mktC + indC + macC;
    const lastNav = navAtDate.get(lastWinDate) ?? (navGbp > 1e-6 ? navGbp : startingCap);
    const weightPct = lastNav > 1e-6 ? (r.endMvGbp / lastNav) * 100 : 0;

    return {
      symbol: r.symbol,
      name: r.name,
      sector: r.sector,
      sectorEtf: r.sectorEtf,
      weightPct,
      marketValueGbp: r.endMvGbp,
      observations: r.days.length,
      estimationObs: betaInfo.estObs,
      heldDays: r.days.length,
      closed: r.closed,
      entryDate: r.entryDate,
      entryPrice: r.entryPrice,
      periodReturnPct: sLink.totalReturnPct,
      marketContribPct: mktC,
      industryContribPct: indC,
      macroContribPct: macC,
      factorContribPct: factorC,
      alphaPct: sLink.alphaPct,
      totalImpactBps,
      factorImpactBps,
      alphaImpactBps,
      marketBeta: factorCount > 0 && basisDefs[0]!.kind === "market" ? (betaInfo.betas[0] ?? null) : null,
      industryBeta: betaInfo.indIdx >= 0 ? (betaInfo.betas[betaInfo.indIdx] ?? null) : null,
      r2: betaInfo.r2,
    };
  });

  stocks.sort((a, b) => Math.abs(b.totalImpactBps) - Math.abs(a.totalImpactBps));
  const factorContribPct = marketContribPct + industryContribPct + macroContribPct;

  return {
    period,
    fromDate: firstWinDate,
    toDate: lastWinDate,
    estimationStartDate: estDates[0] ?? null,
    estimationEndDate: estDates[estDates.length - 1] ?? null,
    estimationObs: estDates.length,
    periodObs: nAct,
    marketProxy,
    ratesSource,
    unavailableMacros,
    totalReturnPct,
    totalReturnBps: totalReturnPct * 100,
    marketContribPct,
    marketContribBps: marketContribPct * 100,
    industryContribPct,
    industryContribBps: industryContribPct * 100,
    macroContribPct,
    macroContribBps: macroContribPct * 100,
    fxContribPct,
    fxContribBps: fxContribPct * 100,
    factorContribPct,
    factorContribBps: factorContribPct * 100,
    alphaPct,
    alphaBps: alphaPct * 100,
    r2: portR2,
    maxOffDiagCorr,
    linked,
    factorRows,
    industryRows,
    macroRows,
    cumulativeSeries,
    factorCumulativeByKey,
    stocks,
  };
}

/**
 * Computes exact orthogonalised factor-based performance attribution for both the
 * portfolio (decomposed into Market, every individual sector ETF, multi-tenor Rates/USD/Credit,
 * and idiosyncratic alpha) and every individual stock over an adjustable period.
 */
export function computeFactorAttribution(input: FactorAttrInput): FactorAttributionResult {
  if (input.tradeReplay) {
    return computeTradeReplayedFactorAttribution(input);
  }
  const {
    positions,
    positionSeries,
    factorSeries,
    navGbp,
    marketProxy = "SPY",
    enabledMacros = ["rates", "usd", "credit"],
    period = "3M",
    customFrom,
    customTo,
    estimationLookbackDays = 252,
  } = input;

  const grossMv = positions.reduce((s, p) => s + Math.abs(p.marketValueGbp), 0);
  const effectiveNav = navGbp > 0 ? navGbp : grossMv;

  const latestDate = findLatestDate(marketProxy, factorSeries, positionSeries);
  if (!latestDate || positions.length === 0) {
    return emptyAttrResult(period, marketProxy);
  }

  const { fromDate, toDate } = resolvePeriodRange(period, latestDate, customFrom, customTo);
  const clippedPosSeries = filterSeriesUpTo(positionSeries, toDate);
  const clippedFactorSeries = filterSeriesUpTo(factorSeries, toDate);

  // Use enough lookback to cover both the selected period and a robust trailing estimation window.
  const marketPts = clippedFactorSeries[marketProxy] ?? [];
  const periodTradingDays = marketPts.filter((p) => p.date >= fromDate && p.date <= toDate).length;
  const estimationDays = Math.max(estimationLookbackDays, periodTradingDays + 1);

  const model = computeFactorModel({
    positions,
    positionSeries: clippedPosSeries,
    factorSeries: clippedFactorSeries,
    navGbp: effectiveNav,
    marketProxy,
    enabledMacros,
    lookbackDays: estimationDays,
    granularity: "detailed",
  });

  // Portfolio-level attribution over the selected period.
  const periodIdx: number[] = [];
  for (let i = 0; i < model.dates.length; i++) {
    const d = model.dates[i]!;
    if (d >= fromDate && d <= toDate) periodIdx.push(i);
  }

  let totalReturnPct = 0;
  let marketContribPct = 0;
  let industryContribPct = 0;
  let macroContribPct = 0;
  let alphaPct = 0;
  let linked: "carino" | "arithmetic" = "carino";
  const factorRows: FactorAttributionRow[] = [];
  const industryRows: FactorAttributionRow[] = [];
  const macroRows: FactorAttributionRow[] = [];
  const cumulativeSeries: CumulativeAttrPoint[] = [];
  const factorCumulativeByKey: Record<string, FactorCumulativePoint[]> = {};

  if (model.portfolio && periodIdx.length > 0 && model.factorPortfolioReturns.length === model.factors.length) {
    const betas = model.portfolio.betas;
    const pReturns = periodIdx.map((i) => model.portfolioReturns[i] ?? 0);
    const fContribs = model.factors.map((_, k) => {
      const fSeries = model.factorPortfolioReturns[k]!;
      const beta = betas[k] ?? 0;
      return periodIdx.map((i) => beta * (fSeries[i] ?? 0));
    });

    const res = carinoLink(pReturns, fContribs);
    totalReturnPct = res.totalReturnPct;
    alphaPct = res.alphaPct;
    linked = res.linked;

    for (let k = 0; k < model.factors.length; k++) {
      const f = model.factors[k]!;
      const fSeries = model.factorPortfolioReturns[k]!;
      const periodF = periodIdx.map((i) => fSeries[i] ?? 0);
      const factorRetPct = compoundReturn(periodF) * 100;
      const contribPct = res.factorContribsPct[k] ?? 0;

      if (f.kind === "market") marketContribPct += contribPct;
      else if (f.kind === "industry") industryContribPct += contribPct;
      else macroContribPct += contribPct;

      const row: FactorAttributionRow = {
        key: f.key,
        label: f.label,
        shortLabel: f.shortLabel,
        kind: f.kind,
        sourceLabel: f.sourceLabel,
        beta: betas[k] ?? 0,
        factorReturnPct: factorRetPct,
        contribPct,
        contribBps: contribPct * 100,
        shareOfTotalPct: Math.abs(totalReturnPct) > 1e-6 ? (contribPct / totalReturnPct) * 100 : null,
      };
      factorRows.push(row);
      if (f.kind === "industry") industryRows.push(row);
      else if (f.kind === "macro") macroRows.push(row);
    }

    factorRows.push({
      key: "alpha",
      label: "Idiosyncratic / Selection Alpha",
      shortLabel: "Alpha",
      kind: "alpha",
      sourceLabel: "Residual",
      beta: null,
      factorReturnPct: null,
      contribPct: alphaPct,
      contribBps: alphaPct * 100,
      shareOfTotalPct: Math.abs(totalReturnPct) > 1e-6 ? (alphaPct / totalReturnPct) * 100 : null,
    });

    // Build daily cumulative linked attribution curve across the period in O(T * F).
    const fCount = model.factors.length;
    const kinds = model.factors.map((f) => f.kind);
    const weightedF = new Float64Array(fCount);
    const arithF = new Float64Array(fCount);
    const factorProd = new Float64Array(fCount).fill(1);
    for (const row of factorRows) factorCumulativeByKey[row.key] = [];
    let weightedAlpha = 0;
    let arithAlpha = 0;
    let arithTotal = 0;
    let compoundProd = 1;
    let canLink = true;

    for (let t = 0; t < periodIdx.length; t++) {
      const d = model.dates[periodIdx[t]!]!;
      const r = pReturns[t] ?? 0;
      arithTotal += r;
      let sumF = 0;
      for (let k = 0; k < fCount; k++) {
        const c = fContribs[k]?.[t] ?? 0;
        arithF[k]! += c;
        sumF += c;
        const fr = model.factorPortfolioReturns[k]?.[periodIdx[t]!] ?? 0;
        factorProd[k] = factorProd[k]! * (1 + fr);
      }
      arithAlpha += r - sumF;

      if (canLink) {
        if (!Number.isFinite(r) || r <= -0.999999) {
          canLink = false;
        } else {
          compoundProd *= 1 + r;
          const kt = Math.abs(r) < 1e-10 ? 1 : Math.log1p(r) / r;
          for (let k = 0; k < fCount; k++) {
            weightedF[k]! += kt * (fContribs[k]?.[t] ?? 0);
          }
          weightedAlpha += kt * (r - sumF);
        }
      }

      let mktP = 0;
      let indP = 0;
      let macP = 0;
      let totalPct: number;
      let alphaPctStep: number;

      if (canLink) {
        const totalReturn = compoundProd - 1;
        const bigK = Math.abs(totalReturn) < 1e-10 ? 1 : Math.log1p(totalReturn) / totalReturn;
        const scale = 100 / bigK;
        totalPct = totalReturn * 100;
        alphaPctStep = weightedAlpha * scale;
        for (let k = 0; k < fCount; k++) {
          const val = weightedF[k]! * scale;
          const kind = kinds[k]!;
          if (kind === "market") mktP += val;
          else if (kind === "industry") indP += val;
          else macP += val;
          factorCumulativeByKey[model.factors[k]!.key]!.push({
            date: d,
            contribPct: val,
            factorRetPct: (factorProd[k]! - 1) * 100,
          });
        }
      } else {
        totalPct = arithTotal * 100;
        alphaPctStep = arithAlpha * 100;
        for (let k = 0; k < fCount; k++) {
          const val = arithF[k]! * 100;
          const kind = kinds[k]!;
          if (kind === "market") mktP += val;
          else if (kind === "industry") indP += val;
          else macP += val;
          factorCumulativeByKey[model.factors[k]!.key]!.push({
            date: d,
            contribPct: val,
            factorRetPct: (factorProd[k]! - 1) * 100,
          });
        }
      }
      factorCumulativeByKey["alpha"]!.push({
        date: d,
        contribPct: alphaPctStep,
        factorRetPct: null,
      });

      cumulativeSeries.push({
        date: d,
        totalPct,
        marketPct: mktP,
        industryPct: indP,
        macroPct: macP,
        alphaPct: alphaPctStep,
      });
    }
  }

  // Individual stock attribution over the exact same period.
  const marketMap = toReturnMap(clippedFactorSeries[marketProxy]);
  const stockMacro = buildStockMacroMaps(clippedFactorSeries, enabledMacros);

  const stocks: StockAttributionRow[] = positions.map((p) => {
    const sym = p.symbol.toUpperCase();
    const etf = resolveSectorEtf(p.sector, p.industry);
    const weight = effectiveNav > 0 ? p.marketValueGbp / effectiveNav : 0;
    const weightPct = weight * 100;
    const posMap = toReturnMap(clippedPosSeries[p.symbol] ?? clippedPosSeries[sym]);

    if (posMap.size === 0 || marketMap.size === 0) {
      return {
        symbol: sym,
        name: p.name ?? sym,
        sector: p.sector ?? null,
        sectorEtf: etf,
        weightPct,
        marketValueGbp: p.marketValueGbp,
        observations: 0,
        estimationObs: 0,
        heldDays: 0,
        closed: false,
        entryDate: null,
        entryPrice: null,
        periodReturnPct: 0,
        marketContribPct: 0,
        industryContribPct: 0,
        macroContribPct: 0,
        factorContribPct: 0,
        alphaPct: 0,
        totalImpactBps: 0,
        factorImpactBps: 0,
        alphaImpactBps: 0,
        marketBeta: null,
        industryBeta: null,
        r2: null,
      };
    }

    const etfMap = toReturnMap(clippedFactorSeries[etf]);
    const useEtfMap = etfMap.size >= 10 ? etfMap : marketMap;
    const estDates = intersectDates([posMap, marketMap, useEtfMap, ...stockMacro.maps]).slice(-estimationDays);
    const sPeriodIdx: number[] = [];
    for (let i = 0; i < estDates.length; i++) {
      const d = estDates[i]!;
      if (d >= fromDate && d <= toDate) sPeriodIdx.push(i);
    }

    const rawY = estDates.map((d) => posMap.get(d) ?? 0);
    const rawFactors = [
      estDates.map((d) => marketMap.get(d) ?? 0),
      estDates.map((d) => useEtfMap.get(d) ?? 0),
      ...stockMacro.maps.map((m) => estDates.map((d) => m.get(d) ?? 0)),
    ];
    const kinds: FactorKind[] = ["market", "industry", ...stockMacro.kinds];
    const reg = runOrthogonalFactorRegression(rawY, rawFactors, kinds);

    if (!reg || sPeriodIdx.length === 0) {
      // Fallback: if we have period returns but insufficient history for regression, put 100% in alpha.
      const fallbackDates = [...posMap.keys()].filter((d) => d >= fromDate && d <= toDate).sort();
      const fbRetPct = compoundReturn(fallbackDates.map((d) => posMap.get(d) ?? 0)) * 100;
      const totalImpactBps = weight * fbRetPct * 100;
      return {
        symbol: sym,
        name: p.name ?? sym,
        sector: p.sector ?? null,
        sectorEtf: etf,
        weightPct,
        marketValueGbp: p.marketValueGbp,
        observations: fallbackDates.length,
        estimationObs: estDates.length,
        heldDays: fallbackDates.length,
        closed: false,
        entryDate: null,
        entryPrice: null,
        periodReturnPct: fbRetPct,
        marketContribPct: 0,
        industryContribPct: 0,
        macroContribPct: 0,
        factorContribPct: 0,
        alphaPct: fbRetPct,
        totalImpactBps,
        factorImpactBps: 0,
        alphaImpactBps: totalImpactBps,
        marketBeta: null,
        industryBeta: null,
        r2: null,
      };
    }

    const pY = sPeriodIdx.map((i) => rawY[i] ?? 0);
    const pFContribs = kinds.map((_, k) => {
      const beta = reg.summary.betas[k] ?? 0;
      const fSeries = reg.factorPortfolioReturns[k]!;
      return sPeriodIdx.map((i) => beta * (fSeries[i] ?? 0));
    });
    const sLink = carinoLink(pY, pFContribs);
    const mktC = sLink.factorContribsPct[0] ?? 0;
    const indC = sLink.factorContribsPct[1] ?? 0;
    let macC = 0;
    for (let k = 2; k < kinds.length; k++) macC += sLink.factorContribsPct[k] ?? 0;
    const factorC = mktC + indC + macC;
    const alphaC = sLink.alphaPct;

    return {
      symbol: sym,
      name: p.name ?? sym,
      sector: p.sector ?? null,
      sectorEtf: etf,
      weightPct,
      marketValueGbp: p.marketValueGbp,
      observations: sPeriodIdx.length,
      estimationObs: estDates.length,
      heldDays: sPeriodIdx.length,
      closed: false,
      entryDate: null,
      entryPrice: null,
      periodReturnPct: sLink.totalReturnPct,
      marketContribPct: mktC,
      industryContribPct: indC,
      macroContribPct: macC,
      factorContribPct: factorC,
      alphaPct: alphaC,
      totalImpactBps: weight * sLink.totalReturnPct * 100,
      factorImpactBps: weight * factorC * 100,
      alphaImpactBps: weight * alphaC * 100,
      marketBeta: reg.summary.betas[0] ?? null,
      industryBeta: reg.summary.betas[1] ?? null,
      r2: reg.summary.r2,
    };
  });

  stocks.sort((a, b) => Math.abs(b.totalImpactBps) - Math.abs(a.totalImpactBps));

  const factorContribPct = marketContribPct + industryContribPct + macroContribPct;

  return {
    period,
    fromDate,
    toDate,
    estimationStartDate: model.dates[0] ?? null,
    estimationEndDate: model.dates[model.dates.length - 1] ?? null,
    estimationObs: model.observations,
    periodObs: periodIdx.length,
    marketProxy,
    ratesSource: model.ratesSource,
    unavailableMacros: model.unavailableMacros,
    totalReturnPct,
    totalReturnBps: totalReturnPct * 100,
    marketContribPct,
    marketContribBps: marketContribPct * 100,
    industryContribPct,
    industryContribBps: industryContribPct * 100,
    macroContribPct,
    macroContribBps: macroContribPct * 100,
    fxContribPct: 0,
    fxContribBps: 0,
    factorContribPct,
    factorContribBps: factorContribPct * 100,
    alphaPct,
    alphaBps: alphaPct * 100,
    r2: model.portfolio?.r2 ?? null,
    maxOffDiagCorr: model.maxOffDiagCorr,
    linked,
    factorRows,
    industryRows,
    macroRows,
    cumulativeSeries,
    factorCumulativeByKey,
    stocks,
  };
}
