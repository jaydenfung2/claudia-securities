import { useEffect, useMemo, useState } from "react";
import {
  api,
  priceKeyOf,
  useApi,
  usePortfolio,
  type Bar,
  type FxRate,
  type HistoryResponse,
  type Listing,
  type Position,
  type Quote,
  type Trade,
} from "@shared/api";
import { todayUk } from "@shared/format";
import { fetchYahooChart, lastCloseAtOrBefore, usePrices } from "@shared/market";
import { buildHistoricalPortfolioCurve, evaluatePortfolio } from "@shared/portfolio/valuation";
import { computeDateBoundedReturn } from "./attrMath";
import type { AttrBenchmark, CurvePoint, ExposurePoint } from "./types";

export const RANGE_OPTIONS = ["1M", "3M", "6M", "YTD", "1Y", "ALL"] as const;
export type RangeKey = (typeof RANGE_OPTIONS)[number] | "CUSTOM";

export const BUILTIN_BENCHMARKS: readonly AttrBenchmark[] = [
  {
    benchId: "builtin:SPY",
    name: "SPY",
    components: [{ symbol: "SPY", weight: 1 }],
    sectorMap: {},
    createdBy: "system",
    createdAt: "",
    version: 1,
  },
  {
    benchId: "builtin:QQQ",
    name: "QQQ",
    components: [{ symbol: "QQQ", weight: 1 }],
    sectorMap: {},
    createdBy: "system",
    createdAt: "",
    version: 1,
  },
  {
    benchId: "builtin:IWV",
    name: "IWV",
    components: [{ symbol: "IWV", weight: 1 }],
    sectorMap: {},
    createdBy: "system",
    createdAt: "",
    version: 1,
  },
  {
    benchId: "builtin:60/40",
    name: "60/40 (SPY/IEF)",
    components: [
      { symbol: "SPY", weight: 0.6 },
      { symbol: "IEF", weight: 0.4 },
    ],
    sectorMap: {},
    createdBy: "system",
    createdAt: "",
    version: 1,
  },
];

export function formatPct(v: number | null | undefined, digits = 2, signed = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const prefix = signed && v > 0 ? "+" : v < 0 ? "−" : "";
  return `${prefix}${Math.abs(v).toFixed(digits)}%`;
}

export function formatRatio(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return v === Infinity ? "∞" : "—";
  return v.toFixed(digits);
}

export function formatMoney(v: number | null | undefined, currency = "GBP"): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const sign = v < 0 ? "−" : "";
  const abs = Math.abs(v).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sym = currency === "GBP" ? "£" : currency === "USD" ? "$" : currency === "EUR" ? "€" : `${currency} `;
  return `${sign}${sym}${abs}`;
}

export function rangeStartDate(range: RangeKey, latestDate: string): string | null {
  if (range === "ALL" || range === "CUSTOM") return null;
  const ms = Date.parse(`${latestDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  if (range === "YTD") return `${d.getUTCFullYear()}-01-01`;
  const days = range === "1M" ? 30 : range === "3M" ? 91 : range === "6M" ? 182 : 365;
  return new Date(ms - days * 86_400_000).toISOString().slice(0, 10);
}

function isIsoDay(s: string | undefined): s is string {
  return Boolean(s && /^\d{4}-\d{2}-\d{2}$/.test(s.trim()));
}

export function filterCurveByRange<T extends { date: string }>(
  rows: readonly T[],
  range: RangeKey,
  customFrom?: string,
  customTo?: string,
): T[] {
  if (rows.length === 0 || range === "ALL") return [...rows];
  const last = rows[rows.length - 1]!.date;
  if (range === "CUSTOM") {
    const safeTo = isIsoDay(customTo) ? customTo.trim() : last;
    const safeFrom = isIsoDay(customFrom) ? customFrom.trim() : rows[0]!.date;
    const lo = safeFrom <= safeTo ? safeFrom : safeTo;
    const hi = safeFrom <= safeTo ? safeTo : safeFrom;
    return rows.filter((r) => r.date >= lo && r.date <= hi);
  }
  const start = rangeStartDate(range, last);
  if (!start) return [...rows];
  return rows.filter((r) => r.date >= start);
}

export function rebaseCurve(curve: readonly CurvePoint[], base = 100): CurvePoint[] {
  if (curve.length === 0) return [];
  const start = curve[0]!.value;
  if (!(start > 0)) return curve.map((p) => ({ date: p.date, value: base }));
  return curve.map((p) => ({ date: p.date, value: (p.value / start) * base }));
}

export function fxToBase(currency: string, base: string, fx: Record<string, { rate: string }>): number {
  const cur = currency.toUpperCase();
  if (cur === base.toUpperCase()) return 1;
  const direct = fx[cur];
  if (direct && Number.isFinite(Number(direct.rate))) return Number(direct.rate);
  if (cur === "GBX") {
    const gbp = fx["GBP"];
    const gbpRate = gbp && Number.isFinite(Number(gbp.rate)) ? Number(gbp.rate) : base.toUpperCase() === "GBP" ? 1 : 1;
    return 0.01 * gbpRate;
  }
  return 1;
}

export interface PositionSnapshot {
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  assetClass: string;
  currency: string;
  quantity: number;
  avgCostBase: number;
  priceBase: number;
  marketValueBase: number;
  unrealizedPnlBase: number;
  periodReturn: number;
  weightNav: number;
  weightGross: number;
  sector: string;
  localReturnPct: number | null;
  fxImpactPct: number | null;
  totalGbpReturnPct: number | null;
  realisedPnlGbp: number;
  closed: boolean;
}

export interface AttrData {
  portfolioId: string | null;
  baseCurrency: string;
  loading: boolean;
  error: string | null;
  benchmarks: AttrBenchmark[];
  savedBenchmarks: AttrBenchmark[];
  selectedBenchmark: AttrBenchmark;
  reloadBenchmarks: () => void;
  reloadPortfolio: () => void;
  positions: Position[];
  trades: Trade[];
  snapshots: PositionSnapshot[];
  portfolioCurve: CurvePoint[];
  benchmarkCurve: CurvePoint[];
  periodReturns: number[];
  cashflows: { date: string; amount: number }[];
  exposureTimeline: ExposurePoint[];
  benchmarkReturnBySymbol: Record<string, number>;
  benchmarkTotalReturn: number;
  navBase: number;
  grossBase: number;
  netBase: number;
  longBase: number;
  shortBase: number;
  range: RangeKey;
  fromDate: string | null;
  toDate: string | null;
  activeDates: string[];
  anchorPrevDate: string | null;
  posBars: Record<string, Bar[]>;
  fxBars: Record<string, Bar[]>;
  liveQuotes: Record<string, Quote>;
  liveFx: Record<string, FxRate>;
  isLiveEnd: boolean;
}

function rangeReturnFromBars(bars: readonly Bar[], range: RangeKey, customFrom?: string, customTo?: string): number {
  const filtered = filterCurveByRange(bars, range, customFrom, customTo);
  if (filtered.length < 2) return 0;
  const first = filtered[0]!.close;
  const last = filtered[filtered.length - 1]!.close;
  return first > 0 ? last / first - 1 : 0;
}

function buildBlendCurve(
  components: readonly { symbol: string; weight: number }[],
  barsBySym: Record<string, Bar[]>,
  dates: readonly string[],
): CurvePoint[] {
  const totalW = components.reduce((s, c) => s + (c.weight > 0 ? c.weight : 0), 0);
  if (totalW <= 0 || dates.length === 0) return [];
  const norm = components.map((c) => ({ symbol: c.symbol.toUpperCase(), w: c.weight / totalW }));

  const curve: CurvePoint[] = [];
  let level = 100;
  const prevClose: Record<string, number> = {};

  for (let i = 0; i < dates.length; i++) {
    const d = dates[i]!;
    if (i === 0) {
      for (const c of norm) {
        const px = lastCloseAtOrBefore(barsBySym[c.symbol] ?? [], d);
        if (px !== null && px > 0) prevClose[c.symbol] = px;
      }
      curve.push({ date: d, value: level });
      continue;
    }
    let wSum = 0;
    let rSum = 0;
    for (const c of norm) {
      const px = lastCloseAtOrBefore(barsBySym[c.symbol] ?? [], d);
      const prev = prevClose[c.symbol];
      if (px !== null && px > 0) {
        if (prev !== undefined && prev > 0) {
          rSum += c.w * (px / prev - 1);
          wSum += c.w;
        }
        prevClose[c.symbol] = px;
      }
    }
    if (wSum > 0) level *= 1 + rSum / wSum;
    curve.push({ date: d, value: level });
  }
  return curve;
}

export { buildBlendCurve, lastCloseAtOrBefore };

export function useAttrData(options: { bench?: string; range?: string; from?: string; to?: string }): AttrData {
  const portfolioRes = usePortfolio();
  const portfolioId = portfolioRes.portfolio?.portfolioId ?? null;
  const baseCurrency = portfolioRes.portfolio?.baseCurrency ?? "GBP";

  const posRes = useApi<Position[]>(portfolioId ? `/api/portfolio/${encodeURIComponent(portfolioId)}/positions?all=1` : null);
  const trRes = useApi<Trade[]>(portfolioId ? `/api/portfolio/${encodeURIComponent(portfolioId)}/trades?limit=500` : null);
  const benchRes = useApi<{ benchmarks: AttrBenchmark[] }>("/api/attr/benchmarks");

  const savedBenchmarks = useMemo(() => benchRes.data?.benchmarks ?? [], [benchRes.data]);
  const benchmarks = useMemo(() => [...BUILTIN_BENCHMARKS, ...savedBenchmarks], [savedBenchmarks]);

  const rawBench = (options.bench ?? portfolioRes.portfolio?.benchmarkSymbol ?? "SPY").trim();
  const selectedBenchmark = useMemo(() => {
    const lower = rawBench.toLowerCase();
    return (
      benchmarks.find(
        (b) => b.name.toLowerCase() === lower || b.benchId.toLowerCase() === lower || b.components[0]?.symbol.toLowerCase() === lower,
      ) ?? BUILTIN_BENCHMARKS[0]!
    );
  }, [benchmarks, rawBench]);

  const customFrom = isIsoDay(options.from) ? options.from.trim() : undefined;
  const customTo = isIsoDay(options.to) ? options.to.trim() : undefined;
  const rawRange = (options.range ?? "1Y").toUpperCase();
  const range: RangeKey =
    customFrom || customTo
      ? "CUSTOM"
      : rawRange === "CUSTOM"
        ? "CUSTOM"
        : (RANGE_OPTIONS as readonly string[]).includes(rawRange)
          ? (rawRange as RangeKey)
          : "1Y";

  const positions = useMemo(() => posRes.data ?? [], [posRes.data]);
  const trades = useMemo(() => (trRes.data ?? []).filter((t) => t.status === "booked"), [trRes.data]);
  const activePositions = useMemo(() => positions.filter((p) => Number(p.quantity) !== 0), [positions]);

  const priceIds = useMemo(() => activePositions.map((p) => p.securityId), [activePositions]);
  const prices = usePrices(priceIds);

  // Resolve benchmark symbols and load daily history for ALL traded securities (open & closed), FX pairs, and benchmark components.
  const [posBars, setPosBars] = useState<Record<string, Bar[]>>({});
  const [fxBars, setFxBars] = useState<Record<string, Bar[]>>({});
  const [benchBars, setBenchBars] = useState<Record<string, Bar[]>>({});
  const [histLoading, setHistLoading] = useState(false);

  const posListingKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of activePositions) {
      if (p.exchange.toUpperCase() === "CASH") continue;
      map.set(p.securityId, `${p.securityId}|${p.exchange}:${p.symbol}`);
    }
    for (const t of trades) {
      if (t.exchange.toUpperCase() === "CASH" || map.has(t.securityId)) continue;
      map.set(t.securityId, `${t.securityId}|${t.exchange}:${t.symbol}`);
    }
    return [...map.values()].slice(0, 30).sort().join(",");
  }, [activePositions, trades]);
  const fxCcyKey = useMemo(
    () =>
      [...new Set(trades.map((t) => (t.exchange === "CASH" ? t.symbol.toUpperCase() : t.currency.toUpperCase())))]
        .filter((c) => c !== "GBP" && c !== "GBX")
        .sort()
        .join(","),
    [trades],
  );
  const benchKey = useMemo(
    () => selectedBenchmark.components.map((c) => c.symbol.toUpperCase()).sort().join(","),
    [selectedBenchmark],
  );

  useEffect(() => {
    const items = posListingKey
      ? posListingKey.split(",").map((s) => {
          const [secId, lid] = s.split("|");
          return { secId: secId!, lid: lid! };
        })
      : [];
    const fxCcys = fxCcyKey ? fxCcyKey.split(",").filter(Boolean) : [];
    const benchSyms = benchKey ? benchKey.split(",").filter(Boolean) : [];
    if (items.length === 0 && benchSyms.length === 0 && fxCcys.length === 0) {
      setPosBars({});
      setFxBars({});
      setBenchBars({});
      return;
    }

    let cancelled = false;
    setHistLoading(true);

    const loadPos = Promise.all(
      items.map(async ({ secId, lid }) => {
        try {
          const res = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(lid)}`);
          return [secId, res.bars] as const;
        } catch {
          return [secId, [] as Bar[]] as const;
        }
      }),
    );

    const loadFx = Promise.all(
      fxCcys.map(async (ccy) => {
        try {
          const res = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(`FX:${ccy}GBP`)}`);
          if (res.bars.length > 0) return [ccy, res.bars] as const;
        } catch {
          // Fall through to Yahoo Finance FX history.
        }
        const chart = await fetchYahooChart(`${ccy}GBP=X`, { range: "5y" });
        return [ccy, chart?.bars ?? []] as const;
      }),
    );

    const loadBench = Promise.all(
      benchSyms.map(async (sym) => {
        try {
          const listings = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(sym)}`);
          const lid = listings[0] ? priceKeyOf(listings[0]) : sym;
          const res = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(lid)}`);
          return [sym, res.bars] as const;
        } catch {
          return [sym, [] as Bar[]] as const;
        }
      }),
    );

    void Promise.all([loadPos, loadFx, loadBench]).then(([pEntries, fEntries, bEntries]) => {
      if (cancelled) return;
      const pMap: Record<string, Bar[]> = {};
      for (const [k, bars] of pEntries) pMap[k] = bars;
      const fMap: Record<string, Bar[]> = {};
      for (const [k, bars] of fEntries) fMap[k] = bars;
      const bMap: Record<string, Bar[]> = {};
      for (const [k, bars] of bEntries) bMap[k] = bars;
      setPosBars(pMap);
      setFxBars(fMap);
      setBenchBars(bMap);
      setHistLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [posListingKey, fxCcyKey, benchKey]);

  const startingCapital = portfolioRes.portfolio?.startingCapital ?? "10000";
  const inceptionDate = portfolioRes.portfolio?.inceptionDate ?? null;

  const computed = useMemo(() => {
    const sectorMap = selectedBenchmark.sectorMap;
    const valuation = evaluatePortfolio({
      startingCapital,
      baseCurrency,
      trades,
      quotes: prices.quotes,
      fx: prices.fx,
    });

    const valBySec = new Map(valuation.allOpenPositions.map((p) => [p.securityId, p]));

    // 1. Live position snapshots from shared valuation engine (plus closed holdings with realised P&L).
    const longBase = valuation.longMarketValueGbp;
    const shortBase = valuation.shortMarketValueGbp;
    const netBase = valuation.netExposureGbp;
    const grossBase = valuation.grossExposureGbp;
    const navBase = valuation.totalNavGbp;

    const openSnapshots: PositionSnapshot[] = activePositions.map((p) => {
      const vp = valBySec.get(p.securityId);
      const qty = vp ? vp.quantity : Number(p.quantity);
      const fx = vp?.liveFxToGbp ?? fxToBase(p.currency, baseCurrency, prices.fx);
      const avgCostBase = vp ? vp.avgCostGbp : Number(p.avgCost) * fx;
      const priceBase = vp && vp.livePriceLocal !== null ? vp.livePriceLocal * fx : avgCostBase;
      const mv = vp ? vp.marketValueGbp : qty * priceBase;
      const bars = posBars[p.securityId] ?? [];
      const periodReturn = rangeReturnFromBars(bars, range, customFrom, customTo);
      return {
        securityId: p.securityId,
        symbol: p.symbol,
        exchange: p.exchange,
        name: p.name,
        assetClass: p.assetClass,
        currency: p.currency,
        quantity: qty,
        avgCostBase,
        priceBase,
        marketValueBase: mv,
        unrealizedPnlBase: vp ? vp.unrealisedPnlGbp : (priceBase - avgCostBase) * qty,
        periodReturn,
        weightNav: navBase !== 0 ? mv / navBase : 0,
        weightGross: grossBase > 0 ? Math.abs(mv) / grossBase : 0,
        sector: sectorMap[p.symbol.toUpperCase()] ?? p.assetClass ?? "Other",
        localReturnPct: vp?.localReturnPct ?? null,
        fxImpactPct: vp?.fxImpactPct ?? null,
        totalGbpReturnPct: vp?.totalGbpReturnPct ?? null,
        realisedPnlGbp: vp?.realisedPnlGbp ?? 0,
        closed: false,
      };
    });

    const closedSnapshots: PositionSnapshot[] = valuation.closedPositions
      .filter((vp) => !vp.isCash)
      .map((vp) => {
        const bars = posBars[vp.securityId] ?? [];
        const periodReturn = rangeReturnFromBars(bars, range, customFrom, customTo);
        return {
          securityId: vp.securityId,
          symbol: vp.symbol,
          exchange: vp.exchange,
          name: vp.name,
          assetClass: "Equity",
          currency: vp.currency,
          quantity: 0,
          avgCostBase: 0,
          priceBase: 0,
          marketValueBase: 0,
          unrealizedPnlBase: 0,
          periodReturn,
          weightNav: 0,
          weightGross: 0,
          sector: sectorMap[vp.symbol.toUpperCase()] ?? "Other",
          localReturnPct: null,
          fxImpactPct: null,
          totalGbpReturnPct: null,
          realisedPnlGbp: vp.realisedPnlGbp,
          closed: true,
        };
      });

    const snapshots: PositionSnapshot[] = [...openSnapshots, ...closedSnapshots];

    // 2. Date grid from position + benchmark history bars
    const dateSet = new Set<string>();
    for (const bars of Object.values(posBars)) for (const b of bars) dateSet.add(b.date);
    for (const bars of Object.values(benchBars)) for (const b of bars) dateSet.add(b.date);
    const allDates = [...dateSet].sort();
    const dates = filterCurveByRange(
      allDates.map((date) => ({ date })),
      range,
      customFrom,
      customTo,
    ).map((x) => x.date);

    // 3. Reconstruct true cash-adjusted daily NAV curve & exposure timeline (zero jump on cash deployment).
    const tradesAsc = [...trades].sort((a, b) => a.tradeDate.localeCompare(b.tradeDate));
    const earliestTrade = tradesAsc[0]?.tradeDate ?? null;
    const curveStart = inceptionDate ?? earliestTrade;
    const curvePoints = buildHistoricalPortfolioCurve({
      startingCapital,
      baseCurrency,
      inceptionDate: curveStart,
      trades: tradesAsc,
      dates,
      posBarsBySecId: posBars,
      fxBarsByCcy: fxBars,
      liveFx: prices.fx,
    });

    const exposureTimeline: ExposurePoint[] = [];
    const portfolioCurve: CurvePoint[] = [];
    const periodReturns: number[] = [];

    let prevNav: number | null = null;
    for (const pt of curvePoints) {
      exposureTimeline.push({
        date: pt.date,
        gross: pt.grossGbp,
        net: pt.netGbp,
        long: pt.longGbp,
        short: pt.shortGbp,
        nav: pt.navGbp,
      });
      if (prevNav !== null && prevNav > 0) {
        const ret = pt.navGbp / prevNav - 1;
        if (Number.isFinite(ret)) periodReturns.push(ret);
      }
      prevNav = pt.navGbp;
      portfolioCurve.push({ date: pt.date, value: pt.twrIndex });
    }

    const activeDates = portfolioCurve.map((p) => p.date);
    const effectiveFromDate = activeDates[0] ?? dates[0] ?? customFrom ?? null;
    const effectiveToDate = activeDates[activeDates.length - 1] ?? dates[dates.length - 1] ?? customTo ?? null;
    const isLiveEnd = range !== "CUSTOM" || !customTo || customTo >= todayUk();

    let anchorPrevDate: string | null = null;
    if (effectiveFromDate) {
      for (let i = allDates.length - 1; i >= 0; i--) {
        if (allDates[i]! < effectiveFromDate) {
          anchorPrevDate = allDates[i]!;
          break;
        }
      }
    }

    // Recompute open snapshot period returns strictly over the aligned portfolio window.
    if (effectiveFromDate && effectiveToDate) {
      for (const s of openSnapshots) {
        s.periodReturn = computeDateBoundedReturn(posBars[s.securityId] ?? [], effectiveFromDate, effectiveToDate);
      }
      for (const s of closedSnapshots) {
        s.periodReturn = computeDateBoundedReturn(posBars[s.securityId] ?? [], effectiveFromDate, effectiveToDate);
      }
    }

    // 4. Benchmark blended curve and component returns aligned to the exact portfolio window.
    const benchDates = activeDates.length > 0 ? activeDates : dates;
    const benchmarkCurve = buildBlendCurve(selectedBenchmark.components, benchBars, benchDates);
    const benchmarkReturnBySymbol: Record<string, number> = {};
    let benchWeightSum = 0;
    let benchRetSum = 0;
    for (const c of selectedBenchmark.components) {
      const sym = c.symbol.toUpperCase();
      const r =
        effectiveFromDate && effectiveToDate
          ? computeDateBoundedReturn(benchBars[sym] ?? [], effectiveFromDate, effectiveToDate)
          : rangeReturnFromBars(benchBars[sym] ?? [], range, customFrom, customTo);
      benchmarkReturnBySymbol[sym] = r;
      benchRetSum += c.weight * r;
      benchWeightSum += c.weight;
    }
    const benchmarkTotalReturn = benchWeightSum > 0 ? benchRetSum / benchWeightSum : 0;

    // 5. XIRR cashflows from booked trades + current terminal NAV
    const cashflows: { date: string; amount: number }[] = [];
    for (const t of tradesAsc) {
      const fx = fxToBase(t.currency, baseCurrency, prices.fx);
      const notional = Number(t.quantity) * Number(t.price) * fx;
      const fees = Number(t.fees) * fx;
      if (!Number.isFinite(notional)) continue;
      // Investor perspective: buys/covers are outflows (negative), sells/shorts are inflows (positive).
      const flow = t.side === "buy" || t.side === "cover" ? -(notional + fees) : notional - fees;
      cashflows.push({ date: t.tradeDate, amount: flow });
    }
    if (cashflows.length > 0 && netBase !== 0) {
      const termDate = effectiveToDate ?? new Date().toISOString().slice(0, 10);
      cashflows.push({ date: termDate, amount: netBase });
    }

    return {
      snapshots,
      portfolioCurve,
      benchmarkCurve,
      periodReturns,
      cashflows,
      exposureTimeline,
      benchmarkReturnBySymbol,
      benchmarkTotalReturn,
      navBase,
      grossBase,
      netBase,
      longBase,
      shortBase,
      fromDate: effectiveFromDate,
      toDate: effectiveToDate,
      activeDates,
      anchorPrevDate,
      isLiveEnd,
    };
  }, [activePositions, trades, posBars, fxBars, benchBars, prices.quotes, prices.fx, baseCurrency, startingCapital, inceptionDate, selectedBenchmark, range, customFrom, customTo]);

  const error =
    portfolioRes.error?.message ??
    posRes.error?.message ??
    trRes.error?.message ??
    benchRes.error?.message ??
    null;

  return {
    portfolioId,
    baseCurrency,
    loading: portfolioRes.loading || posRes.loading || trRes.loading || histLoading,
    error,
    benchmarks,
    savedBenchmarks,
    selectedBenchmark,
    reloadBenchmarks: benchRes.reload,
    reloadPortfolio: () => {
      posRes.reload();
      trRes.reload();
    },
    positions,
    trades,
    range,
    posBars,
    fxBars,
    liveQuotes: prices.quotes,
    liveFx: prices.fx,
    ...computed,
  };
}
