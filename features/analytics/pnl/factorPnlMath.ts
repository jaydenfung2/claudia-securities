import type { Bar, FxRate, Quote, Trade } from "@shared/api";
import { effectiveBookedTrades } from "@shared/portfolio/valuation";
import {
  resolveSectorEtf,
  runOrthogonalFactorRegression,
  toInvertedYieldChangeMap,
  toReturnMap,
  type FactorKind,
  type MacroFactorKey,
  type MarketProxy,
} from "@features/analytics/risk/factorMath";
import type { DailyClosePoint } from "@features/analytics/risk/types";
import {
  decomposeHoldingPnl,
  fixedFxToGbp,
  gbpPerUnitFromPair,
  resolveCustomDateRange,
  windowStartDate,
  type PnlWindow,
} from "./pnlMath";

export interface FactorPnlDriverRow {
  key: string;
  label: string;
  shortLabel: string;
  kind: "market" | "industry" | "macro" | "alpha" | "fx" | "cross";
  avgBeta: number | null;
  factorReturnPct: number | null;
  pnlGbp: number;
  contribBps: number | null;
  shareOfTotalPct: number | null;
}

export interface StockFactorPnlRow {
  securityId: string;
  symbol: string;
  name: string;
  sectorEtf: string;
  heldDays: number;
  currentQty: number;
  closed: boolean;
  avgExposureGbp: number;
  localPnlGbp: number;
  marketPnlGbp: number;
  industryPnlGbp: number;
  macroPnlGbp: number;
  alphaPnlGbp: number;
  fxPnlGbp: number;
  crossPnlGbp: number;
  totalPnlGbp: number;
  marketBeta: number | null;
  industryBeta: number | null;
  r2: number | null;
}

export interface FactorPnlResult {
  window: PnlWindow;
  fromDate: string | null;
  toDate: string | null;
  marketProxy: MarketProxy;
  observations: number;
  totalPnlGbp: number;
  localPnlGbp: number;
  fxPnlGbp: number;
  crossPnlGbp: number;
  marketPnlGbp: number;
  industryPnlGbp: number;
  macroPnlGbp: number;
  factorTotalPnlGbp: number;
  alphaPnlGbp: number;
  avgMarketBeta: number | null;
  driverRows: FactorPnlDriverRow[];
  stockRows: StockFactorPnlRow[];
  /** Cumulative daily GBP P&L series keyed by driverRow.key. */
  driverCumulativeByKey: Record<string, { date: string; pnlGbp: number }[]>;
}

export interface DayByDayFactorPnlInput {
  windowKey: PnlWindow;
  refDateIso: string;
  customFrom?: string;
  customTo?: string;
  trades: readonly Trade[];
  posBarsBySecId: Readonly<Record<string, readonly Bar[]>>;
  fxBarsByCcy: Readonly<Record<string, { pair: string; bars: readonly Bar[] }>>;
  quotes?: Readonly<Record<string, Quote>>;
  liveFx?: Readonly<Record<string, FxRate>>;
  factorSeries: Readonly<Record<string, readonly DailyClosePoint[]>>;
  sectorBySymbol: Readonly<Record<string, string | null | undefined>>;
  navGbp: number;
  marketProxy?: MarketProxy;
  enabledMacros?: readonly MacroFactorKey[];
  estimationLookbackDays?: number;
  inceptionDateIso?: string | null;
}

const EPS = 1e-10;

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

function buildMacroFactorDefs(
  factorSeries: Readonly<Record<string, readonly DailyClosePoint[]>>,
  enabledMacros: readonly MacroFactorKey[],
): Array<{ key: MacroFactorKey; label: string; shortLabel: string; map: Map<string, number> }> {
  const out: Array<{ key: MacroFactorKey; label: string; shortLabel: string; map: Map<string, number> }> = [];
  for (const key of enabledMacros) {
    if (key === "rates") {
      const tlt = toReturnMap(factorSeries["TLT"]);
      if (tlt.size >= 10) {
        out.push({ key, label: "Rates (TLT ⊥ Prior)", shortLabel: "Rates", map: tlt });
      } else {
        const tnx = toInvertedYieldChangeMap(factorSeries["^TNX"]);
        if (tnx.size >= 10) out.push({ key, label: "Rates (−Δ^TNX ⊥ Prior)", shortLabel: "Rates", map: tnx });
      }
    } else if (key === "usd") {
      const dxy = toReturnMap(factorSeries["DX-Y.NYB"]);
      if (dxy.size >= 10) out.push({ key, label: "USD (DXY ⊥ Prior)", shortLabel: "USD", map: dxy });
    } else if (key === "credit") {
      const hyg = toReturnMap(factorSeries["HYG"]);
      const lqd = toReturnMap(factorSeries["LQD"]);
      const common = intersectDates([hyg, lqd]);
      if (common.length >= 10) {
        const diff = new Map<string, number>();
        for (const d of common) diff.set(d, (hyg.get(d) ?? 0) - (lqd.get(d) ?? 0));
        out.push({ key, label: "Credit (HYG−LQD ⊥ Prior)", shortLabel: "Credit", map: diff });
      }
    }
  }
  return out;
}

function compoundReturn(vals: readonly number[]): number {
  let prod = 1;
  for (const r of vals) {
    if (!Number.isFinite(r) || r <= -0.999999) return vals.reduce((s, x) => s + x, 0);
    prod *= 1 + r;
  }
  return prod - 1;
}

/**
 * Day-by-day holdings-aware orthogonalised Factor P&L Attribution.
 *
 * Replays actual booked trades across each trading day inside the selected window:
 *   - Securities bought mid-window receive zero factor attribution before purchase.
 *   - Securities sold/closed mid-window are included for the days held and stop accruing after exit.
 *   - Factor attribution uses each day's carried opening GBP exposure (qRemain * pPrev * fxPrev).
 *   - Exact reconciliation holds per stock and at portfolio level:
 *       Market + Industry + Macro + Selection Alpha === Local P&L
 *       Local P&L + FX Translation + Cross Term === Total Window P&L
 */
export function computeFactorPnl(input: DayByDayFactorPnlInput): FactorPnlResult {
  const {
    windowKey,
    refDateIso,
    customFrom,
    customTo,
    trades,
    posBarsBySecId,
    fxBarsByCcy,
    quotes = {},
    liveFx = {},
    factorSeries,
    sectorBySymbol,
    navGbp,
    marketProxy = "SPY",
    enabledMacros = ["rates", "usd", "credit"],
    estimationLookbackDays = 252,
    inceptionDateIso = null,
  } = input;

  const empty: FactorPnlResult = {
    window: windowKey,
    fromDate: null,
    toDate: null,
    marketProxy,
    observations: 0,
    totalPnlGbp: 0,
    localPnlGbp: 0,
    fxPnlGbp: 0,
    crossPnlGbp: 0,
    marketPnlGbp: 0,
    industryPnlGbp: 0,
    macroPnlGbp: 0,
    factorTotalPnlGbp: 0,
    alphaPnlGbp: 0,
    avgMarketBeta: null,
    driverRows: [],
    stockRows: [],
    driverCumulativeByKey: {},
  };

  const booked = effectiveBookedTrades(trades).filter((t) => t.exchange.trim().toUpperCase() !== "CASH");
  if (booked.length === 0) return empty;

  // Group trades & metadata by securityId (both open AND closed securities).
  const secMeta = new Map<string, { securityId: string; symbol: string; name: string; currency: string; trades: Trade[] }>();
  for (const t of booked) {
    const existing = secMeta.get(t.securityId);
    if (existing) existing.trades.push(t);
    else {
      secMeta.set(t.securityId, {
        securityId: t.securityId,
        symbol: t.symbol.trim().toUpperCase(),
        name: t.name,
        currency: t.currency.trim().toUpperCase(),
        trades: [t],
      });
    }
  }

  // Sort clean daily bars per security and FX currency.
  const cleanPosBars: Record<string, Bar[]> = {};
  const allDateSet = new Set<string>();
  for (const [secId, bars] of Object.entries(posBarsBySecId)) {
    const clean = bars.filter((b) => Number.isFinite(b.close) && b.close > 0).slice().sort((a, b) => a.date.localeCompare(b.date));
    cleanPosBars[secId] = clean;
    for (const b of clean) allDateSet.add(b.date);
  }
  const cleanFxBars: Record<string, { pair: string; bars: Bar[] }> = {};
  for (const [ccy, entry] of Object.entries(fxBarsByCcy)) {
    cleanFxBars[ccy.toUpperCase()] = {
      pair: entry.pair,
      bars: entry.bars.filter((b) => Number.isFinite(b.close) && b.close > 0).slice().sort((a, b) => a.date.localeCompare(b.date)),
    };
  }
  for (const pt of factorSeries[marketProxy] ?? []) allDateSet.add(pt.date);

  const baseRef = /^\d{4}-\d{2}-\d{2}$/.test(refDateIso) ? refDateIso : [...allDateSet].sort().at(-1) ?? "";
  const customBounds = windowKey === "CUSTOM" ? resolveCustomDateRange(baseRef, customFrom, customTo) : null;
  const safeRef = customBounds ? customBounds.toDate : baseRef;
  const isLiveEnd = !customBounds || safeRef >= baseRef;

  let earliestTradeDate: string | null = null;
  for (const t of booked) {
    if (!earliestTradeDate || t.tradeDate < earliestTradeDate) earliestTradeDate = t.tradeDate;
    if ((windowKey === "SI" || windowKey === "CUSTOM") && (!safeRef || t.tradeDate <= safeRef)) allDateSet.add(t.tradeDate);
  }
  const allDates = [...allDateSet].filter((d) => !safeRef || d <= safeRef).sort();
  if (allDates.length === 0) return empty;

  const rawStart =
    customBounds
      ? customBounds.fromDate
      : windowKey === "SI"
        ? (inceptionDateIso && /^\d{4}-\d{2}-\d{2}$/.test(inceptionDateIso)
            ? inceptionDateIso
            : earliestTradeDate ?? allDates[0]!)
        : windowStartDate(windowKey, safeRef || allDates[allDates.length - 1]!, inceptionDateIso);
  let windowDates = allDates.filter((d) => d >= rawStart && (!customBounds || d <= customBounds.toDate));
  if (windowKey === "1D" && windowDates.length > 1) {
    windowDates = windowDates.slice(-1);
  }
  if (windowDates.length === 0) windowDates = allDates.slice(-1);
  const firstWinDate = windowDates[0]!;
  const lastWinDate = windowDates[windowDates.length - 1]!;
  const priorDateIdx = allDates.indexOf(firstWinDate) - 1;
  const anchorPrevDate = priorDateIdx >= 0 ? allDates[priorDateIdx]! : null;

  // Clip factor series up to lastWinDate and construct daily orthogonal return maps.
  const clippedFactorSeries: Record<string, DailyClosePoint[]> = {};
  for (const [sym, pts] of Object.entries(factorSeries)) {
    clippedFactorSeries[sym.toUpperCase()] = pts.filter((p) => p.date <= lastWinDate);
  }
  const marketMap = toReturnMap(clippedFactorSeries[marketProxy]);
  const macroDefs = buildMacroFactorDefs(clippedFactorSeries, enabledMacros);

  const fxRateAt = (ccy: string, date: string, isLastDay: boolean): number => {
    const upper = ccy.toUpperCase();
    const fixed = fixedFxToGbp(upper);
    if (fixed !== null) return fixed;
    if (isLastDay && isLiveEnd && liveFx[upper]) {
      const n = Number(liveFx[upper]!.rate);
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
    const live = isLiveEnd && liveFx[upper] ? Number(liveFx[upper]!.rate) : NaN;
    return Number.isFinite(live) && live > 0 ? live : 1;
  };

  const priceAt = (secId: string, date: string, fallbackPx: number, isLastDay: boolean): number => {
    if (isLastDay && isLiveEnd && quotes[secId]) {
      const n = Number(quotes[secId]!.price);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const bar = lastBarAtOrBefore(cleanPosBars[secId], date);
    if (bar && bar.close > 0) return bar.close;
    return fallbackPx > 0 ? fallbackPx : 1;
  };

  // Portfolio-level accumulators
  const industryGbpByEtf = new Map<string, number>();
  const industryBetaNumByEtf = new Map<string, number>();
  const industryBetaHasData = new Set<string>();
  const industryReturnByEtf = new Map<string, number[]>();
  const macroGbpByKey = new Map<MacroFactorKey, number>();
  const macroBetaNumByKey = new Map<MacroFactorKey, number>();
  const macroBetaHasData = new Set<MacroFactorKey>();
  const macroRetMaps = new Map<MacroFactorKey, Map<string, number>>();
  const macroMetaByKey = new Map<MacroFactorKey, { label: string; shortLabel: string }>();
  const dailyDriverMap = new Map<string, Map<string, number>>();
  const addDailyDriver = (key: string, date: string, amount: number) => {
    let m = dailyDriverMap.get(key);
    if (!m) {
      m = new Map<string, number>();
      dailyDriverMap.set(key, m);
    }
    m.set(date, (m.get(date) ?? 0) + amount);
  };
  for (const m of macroDefs) {
    macroGbpByKey.set(m.key, 0);
    macroMetaByKey.set(m.key, { label: m.label, shortLabel: m.shortLabel });
  }

  let totalMarketPnl = 0;
  let totalIndustryPnl = 0;
  let totalMacroPnl = 0;
  let totalAlphaPnl = 0;
  let totalLocalPnl = 0;
  let totalFxPnl = 0;
  let totalCrossPnl = 0;
  let weightedBetaNum = 0;
  let weightedBetaDen = 0;
  const activeDatesSet = new Set<string>();
  const effectiveLookback = Math.max(estimationLookbackDays, windowDates.length + 10);

  const stockRows: StockFactorPnlRow[] = [];

  for (const meta of secMeta.values()) {
    const bars = cleanPosBars[meta.securityId] ?? [];
    const clippedPosPts: DailyClosePoint[] = bars.filter((b) => b.date <= lastWinDate).map((b) => ({ date: b.date, close: b.close }));
    const sectorEtf = resolveSectorEtf(sectorBySymbol[meta.symbol] ?? null, null);
    const etfMapRaw = toReturnMap(clippedFactorSeries[sectorEtf]);
    const useEtfMap = etfMapRaw.size >= 10 ? etfMapRaw : marketMap;

    // Fit per-security orthogonal factor regression up to lastWinDate.
    let marketBeta: number | null = null;
    let industryBeta: number | null = null;
    const macroBetas: number[] = [];
    let r2: number | null = null;
    const orthoFactorMaps: Map<string, number>[] = [];

    const posMap = toReturnMap(clippedPosPts);
    if (posMap.size >= 10 && marketMap.size >= 10) {
      const estDates = intersectDates([posMap, marketMap, useEtfMap, ...macroDefs.map((m) => m.map)]).slice(-effectiveLookback);
      if (estDates.length >= macroDefs.length + 5) {
        const rawY = estDates.map((d) => posMap.get(d) ?? 0);
        const rawFactors = [
          estDates.map((d) => marketMap.get(d) ?? 0),
          estDates.map((d) => useEtfMap.get(d) ?? 0),
          ...macroDefs.map((m) => estDates.map((d) => m.map.get(d) ?? 0)),
        ];
        const kinds: FactorKind[] = ["market", "industry", ...macroDefs.map((): FactorKind => "macro")];
        const reg = runOrthogonalFactorRegression(rawY, rawFactors, kinds);
        if (reg) {
          marketBeta = reg.summary.betas[0] ?? null;
          industryBeta = reg.summary.betas[1] ?? null;
          for (let k = 0; k < macroDefs.length; k++) {
            macroBetas.push(reg.summary.betas[2 + k] ?? 0);
          }
          r2 = reg.summary.r2;
          // Store un-demeaned orthogonal daily factor returns keyed by date.
          for (let k = 0; k < reg.factorPortfolioReturns.length; k++) {
            const fMap = new Map<string, number>();
            const arr = reg.factorPortfolioReturns[k]!;
            estDates.forEach((d, idx) => fMap.set(d, arr[idx] ?? 0));
            orthoFactorMaps.push(fMap);
          }
          if (!industryReturnByEtf.has(sectorEtf) && orthoFactorMaps[1]) {
            const indSeries: number[] = [];
            for (const d of windowDates) {
              const v = orthoFactorMaps[1]!.get(d);
              if (v !== undefined) indSeries.push(v);
            }
            if (indSeries.length > 0) industryReturnByEtf.set(sectorEtf, indSeries);
          }
          macroDefs.forEach((m, k) => {
            if (!macroRetMaps.has(m.key) && orthoFactorMaps[2 + k]) {
              macroRetMaps.set(m.key, orthoFactorMaps[2 + k]!);
            }
          });
        }
      }
    }

    // Initialise signed position entering windowDates[0].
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

    let secLocal = 0;
    let secFx = 0;
    let secCross = 0;
    let secTotal = 0;
    let secMarket = 0;
    let secIndustry = 0;
    let secMacro = 0;
    let secAlpha = 0;
    let heldDays = 0;
    let sumAbsExpGbp = 0;
    let secSignedExpSum = 0;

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

      const pPrev = prevDate ? priceAt(meta.securityId, prevDate, lastTradePx, false) : lastTradePx || priceAt(meta.securityId, d, 0, isLastDay);
      const fxPrev = prevDate ? fxRateAt(meta.currency, prevDate, false) : lastTradeFx;
      const pCur = priceAt(meta.securityId, d, pPrev, isLastDay);
      const fxCur = fxRateAt(meta.currency, d, isLastDay);

      // Separate carried shares vs shares closed or opened during day d.
      let qCarry = qty;
      let dayLocal = 0;
      let dayFx = 0;
      let dayCross = 0;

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
          // Closing leg against carried position: held from (pPrev, fxPrev) to (pTr, fxTr).
          const closing = Math.min(Math.abs(dq), Math.abs(qCarry));
          const signedClosed = openSign * closing;
          const legClose = decomposeHoldingPnl(signedClosed, pPrev, pTr, fxPrev, fxTr);
          dayLocal += legClose.localPnlGbp;
          dayFx += legClose.fxPnlGbp;
          dayCross += legClose.crossPnlGbp;
          qCarry -= signedClosed;

          const rem = Math.abs(dq) - closing;
          if (rem > EPS) {
            // Flipped excess opened on day d: held from (pTr, fxTr) to (pCur, fxCur).
            const legOpen = decomposeHoldingPnl(deltaSign * rem, pTr, pCur, fxTr, fxCur);
            dayLocal += legOpen.localPnlGbp;
            dayFx += legOpen.fxPnlGbp;
            dayCross += legOpen.crossPnlGbp;
          }
        } else {
          // Opening/adding on day d: held from (pTr, fxTr) to (pCur, fxCur).
          const legOpen = decomposeHoldingPnl(dq, pTr, pCur, fxTr, fxCur);
          dayLocal += legOpen.localPnlGbp;
          dayFx += legOpen.fxPnlGbp;
          dayCross += legOpen.crossPnlGbp;
        }
        qty += dq;
      }

      if (Math.abs(qCarry) > EPS) {
        const legCarry = decomposeHoldingPnl(qCarry, pPrev, pCur, fxPrev, fxCur);
        dayLocal += legCarry.localPnlGbp;
        dayFx += legCarry.fxPnlGbp;
        dayCross += legCarry.crossPnlGbp;
      }

      const dayTotal = dayLocal + dayFx + dayCross;
      const carryExpGbp = qCarry * pPrev * fxPrev;

      // Factor attribution applies STRICTLY to carried opening exposure on day d.
      let dayMkt = 0;
      let dayInd = 0;
      let dayMac = 0;
      if (Math.abs(qCarry) > EPS && orthoFactorMaps.length >= 2 && marketBeta !== null && industryBeta !== null) {
        const fMkt = orthoFactorMaps[0]?.get(d);
        const fInd = orthoFactorMaps[1]?.get(d);
        if (fMkt !== undefined && fInd !== undefined) {
          dayMkt = carryExpGbp * marketBeta * fMkt;
          dayInd = carryExpGbp * industryBeta * fInd;
          industryGbpByEtf.set(sectorEtf, (industryGbpByEtf.get(sectorEtf) ?? 0) + dayInd);
          addDailyDriver("market", d, dayMkt);
          addDailyDriver(`ind_${sectorEtf}`, d, dayInd);
          for (let k = 0; k < macroDefs.length; k++) {
            const fm = orthoFactorMaps[2 + k]?.get(d);
            if (fm !== undefined) {
              const mPnl = carryExpGbp * (macroBetas[k] ?? 0) * fm;
              dayMac += mPnl;
              const mk = macroDefs[k]!.key;
              macroGbpByKey.set(mk, (macroGbpByKey.get(mk) ?? 0) + mPnl);
              addDailyDriver(mk, d, mPnl);
            }
          }
        }
      }
      const dayAlpha = dayLocal - (dayMkt + dayInd + dayMac);
      addDailyDriver("alpha", d, dayAlpha);
      if (Math.abs(dayFx) > 0) addDailyDriver("fx", d, dayFx);
      if (Math.abs(dayCross) > 0) addDailyDriver("cross", d, dayCross);

      secLocal += dayLocal;
      secFx += dayFx;
      secCross += dayCross;
      secTotal += dayTotal;
      secMarket += dayMkt;
      secIndustry += dayInd;
      secMacro += dayMac;
      secAlpha += dayAlpha;
      heldDays += 1;
      const effSignedExp = Math.abs(carryExpGbp) > EPS ? carryExpGbp : qty * pCur * fxCur;
      secSignedExpSum += effSignedExp;
      sumAbsExpGbp += Math.abs(effSignedExp);
      activeDatesSet.add(d);

      prevDate = d;
    }

    if (heldDays === 0) continue;

    const avgExpGbp = sumAbsExpGbp / heldDays;
    if (marketBeta !== null && sumAbsExpGbp > 0) {
      weightedBetaNum += marketBeta * secSignedExpSum;
      weightedBetaDen += sumAbsExpGbp;
      if (industryBeta !== null && Number.isFinite(industryBeta)) {
        industryBetaNumByEtf.set(sectorEtf, (industryBetaNumByEtf.get(sectorEtf) ?? 0) + industryBeta * secSignedExpSum);
        industryBetaHasData.add(sectorEtf);
        if (!industryGbpByEtf.has(sectorEtf)) industryGbpByEtf.set(sectorEtf, 0);
      }
      for (let k = 0; k < macroDefs.length; k++) {
        const mb = macroBetas[k];
        if (mb !== undefined && Number.isFinite(mb)) {
          const mk = macroDefs[k]!.key;
          macroBetaNumByKey.set(mk, (macroBetaNumByKey.get(mk) ?? 0) + mb * secSignedExpSum);
          macroBetaHasData.add(mk);
        }
      }
    }

    totalLocalPnl += secLocal;
    totalFxPnl += secFx;
    totalCrossPnl += secCross;
    totalAlphaPnl += secAlpha;
    totalMarketPnl += secMarket;
    totalIndustryPnl += secIndustry;
    totalMacroPnl += secMacro;

    stockRows.push({
      securityId: meta.securityId,
      symbol: meta.symbol,
      name: meta.name,
      sectorEtf,
      heldDays,
      currentQty: Math.abs(qty) <= EPS ? 0 : qty,
      closed: Math.abs(qty) <= EPS,
      avgExposureGbp: avgExpGbp,
      localPnlGbp: secLocal,
      marketPnlGbp: secMarket,
      industryPnlGbp: secIndustry,
      macroPnlGbp: secMacro,
      alphaPnlGbp: secAlpha,
      fxPnlGbp: secFx,
      crossPnlGbp: secCross,
      totalPnlGbp: secTotal,
      marketBeta,
      industryBeta,
      r2,
    });
  }

  stockRows.sort((a, b) => Math.abs(b.totalPnlGbp) - Math.abs(a.totalPnlGbp));
  const totalPnlGbp = totalLocalPnl + totalFxPnl + totalCrossPnl;
  const denomNav = navGbp > 1e-6 ? navGbp : Math.max(1, stockRows.reduce((s, r) => s + r.avgExposureGbp, 0));
  const bpsOf = (gbp: number) => (denomNav > 1e-6 ? (gbp / denomNav) * 10_000 : null);
  const shareOf = (gbp: number) => (Math.abs(totalPnlGbp) > 1e-6 ? (gbp / totalPnlGbp) * 100 : null);

  const avgMarketBeta = weightedBetaDen > 0 ? weightedBetaNum / weightedBetaDen : null;
  const mktWinRet = compoundReturn(windowDates.map((d) => marketMap.get(d) ?? 0)) * 100;

  const driverRows: FactorPnlDriverRow[] = [
    {
      key: "market",
      label: `Market (${marketProxy})`,
      shortLabel: `Mkt ${marketProxy}`,
      kind: "market",
      avgBeta: avgMarketBeta,
      factorReturnPct: mktWinRet,
      pnlGbp: totalMarketPnl,
      contribBps: bpsOf(totalMarketPnl),
      shareOfTotalPct: shareOf(totalMarketPnl),
    },
  ];

  for (const [etf, pnl] of [...industryGbpByEtf.entries()].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))) {
    const indRets = industryReturnByEtf.get(etf);
    driverRows.push({
      key: `ind_${etf}`,
      label: `Industry ${etf} (⊥ Mkt)`,
      shortLabel: etf,
      kind: "industry",
      avgBeta: weightedBetaDen > 0 && industryBetaHasData.has(etf) ? (industryBetaNumByEtf.get(etf) ?? 0) / weightedBetaDen : null,
      factorReturnPct: indRets ? compoundReturn(indRets) * 100 : null,
      pnlGbp: pnl,
      contribBps: bpsOf(pnl),
      shareOfTotalPct: shareOf(pnl),
    });
  }

  for (const m of macroDefs) {
    const pnl = macroGbpByKey.get(m.key) ?? 0;
    const mMap = macroRetMaps.get(m.key);
    const mRets = mMap ? windowDates.map((d) => mMap.get(d) ?? 0) : null;
    driverRows.push({
      key: m.key,
      label: macroMetaByKey.get(m.key)?.label ?? m.label,
      shortLabel: macroMetaByKey.get(m.key)?.shortLabel ?? m.shortLabel,
      kind: "macro",
      avgBeta: weightedBetaDen > 0 && macroBetaHasData.has(m.key) ? (macroBetaNumByKey.get(m.key) ?? 0) / weightedBetaDen : null,
      factorReturnPct: mRets ? compoundReturn(mRets) * 100 : null,
      pnlGbp: pnl,
      contribBps: bpsOf(pnl),
      shareOfTotalPct: shareOf(pnl),
    });
  }

  driverRows.push({
    key: "alpha",
    label: "Selection Alpha (Residual)",
    shortLabel: "Alpha",
    kind: "alpha",
    avgBeta: null,
    factorReturnPct: null,
    pnlGbp: totalAlphaPnl,
    contribBps: bpsOf(totalAlphaPnl),
    shareOfTotalPct: shareOf(totalAlphaPnl),
  });

  if (Math.abs(totalFxPnl) > 1e-6) {
    driverRows.push({
      key: "fx",
      label: "FX Translation",
      shortLabel: "FX",
      kind: "fx",
      avgBeta: null,
      factorReturnPct: null,
      pnlGbp: totalFxPnl,
      contribBps: bpsOf(totalFxPnl),
      shareOfTotalPct: shareOf(totalFxPnl),
    });
  }
  if (Math.abs(totalCrossPnl) > 1e-6) {
    driverRows.push({
      key: "cross",
      label: "Cross Term (ΔP × ΔFX)",
      shortLabel: "Cross",
      kind: "cross",
      avgBeta: null,
      factorReturnPct: null,
      pnlGbp: totalCrossPnl,
      contribBps: bpsOf(totalCrossPnl),
      shareOfTotalPct: shareOf(totalCrossPnl),
    });
  }

  const driverCumulativeByKey: Record<string, { date: string; pnlGbp: number }[]> = {};
  const orderedActiveDates = [...activeDatesSet].sort();
  for (const row of driverRows) {
    const byDate = dailyDriverMap.get(row.key);
    let running = 0;
    const pts: { date: string; pnlGbp: number }[] = [];
    for (const d of orderedActiveDates) {
      running += byDate?.get(d) ?? 0;
      pts.push({ date: d, pnlGbp: running });
    }
    driverCumulativeByKey[row.key] = pts;
  }

  return {
    window: windowKey,
    fromDate: firstWinDate,
    toDate: lastWinDate,
    marketProxy,
    observations: activeDatesSet.size,
    totalPnlGbp,
    localPnlGbp: totalLocalPnl,
    fxPnlGbp: totalFxPnl,
    crossPnlGbp: totalCrossPnl,
    marketPnlGbp: totalMarketPnl,
    industryPnlGbp: totalIndustryPnl,
    macroPnlGbp: totalMacroPnl,
    factorTotalPnlGbp: totalMarketPnl + totalIndustryPnl + totalMacroPnl,
    alphaPnlGbp: totalAlphaPnl,
    avgMarketBeta,
    driverRows,
    stockRows,
    driverCumulativeByKey,
  };
}
