import {
  computeFactorModel,
  RATE_TENORS,
  resolveSectorEtf,
  runOrthogonalFactorRegression,
  toInvertedYieldChangeMap,
  toReturnMap,
  type FactorKind,
  type MacroFactorKey,
  type MarketProxy,
} from "@features/analytics/risk/factorMath";
import type { DailyClosePoint, RiskPositionInput } from "@features/analytics/risk/types";

export const FACTOR_ATTR_PERIODS = ["1W", "1M", "3M", "6M", "YTD", "1Y", "CUSTOM"] as const;
export type FactorAttrPeriod = (typeof FACTOR_ATTR_PERIODS)[number];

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
}

export interface FactorAttributionRow {
  key: string;
  label: string;
  shortLabel: string;
  kind: "market" | "industry" | "macro" | "alpha";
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
  alphaPct: number;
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
): { fromDate: string; toDate: string } {
  const safeTo = period === "CUSTOM" && customTo && /^\d{4}-\d{2}-\d{2}$/.test(customTo)
    ? customTo
    : latestDate;

  if (period === "CUSTOM" && customFrom && /^\d{4}-\d{2}-\d{2}$/.test(customFrom)) {
    return customFrom <= safeTo
      ? { fromDate: customFrom, toDate: safeTo }
      : { fromDate: safeTo, toDate: customFrom };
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

/**
 * Computes exact orthogonalised factor-based performance attribution for both the
 * portfolio (decomposed into Market, every individual sector ETF, multi-tenor Rates/USD/Credit,
 * and idiosyncratic alpha) and every individual stock over an adjustable period.
 */
export function computeFactorAttribution(input: FactorAttrInput): FactorAttributionResult {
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
      stocks: [],
    };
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
    let weightedAlpha = 0;
    let arithAlpha = 0;
    let arithTotal = 0;
    let compoundProd = 1;
    let canLink = true;

    for (let t = 0; t < periodIdx.length; t++) {
      const r = pReturns[t] ?? 0;
      arithTotal += r;
      let sumF = 0;
      for (let k = 0; k < fCount; k++) {
        const c = fContribs[k]?.[t] ?? 0;
        arithF[k]! += c;
        sumF += c;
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
        }
      }

      cumulativeSeries.push({
        date: model.dates[periodIdx[t]!]!,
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
    stocks,
  };
}
