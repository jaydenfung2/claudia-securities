import { useEffect, useMemo, useState } from "react";
import {
  api,
  priceKeyOf,
  useApi,
  usePortfolio,
  type Bar,
  type HistoryResponse,
  type Listing,
  type Position,
  type Trade,
} from "@shared/api";
import { usePrices } from "@shared/market";
import type { AttrBenchmark, CurvePoint, ExposurePoint } from "./types";

export const RANGE_OPTIONS = ["1M", "3M", "6M", "YTD", "1Y", "ALL"] as const;
export type RangeKey = (typeof RANGE_OPTIONS)[number];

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
  if (range === "ALL") return null;
  const ms = Date.parse(`${latestDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  if (range === "YTD") return `${d.getUTCFullYear()}-01-01`;
  const days = range === "1M" ? 30 : range === "3M" ? 91 : range === "6M" ? 182 : 365;
  return new Date(ms - days * 86_400_000).toISOString().slice(0, 10);
}

export function filterCurveByRange<T extends { date: string }>(rows: readonly T[], range: RangeKey): T[] {
  if (rows.length === 0 || range === "ALL") return [...rows];
  const last = rows[rows.length - 1]!.date;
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
}

function lastCloseAtOrBefore(bars: readonly Bar[], date: string): number | null {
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
  return ans >= 0 ? bars[ans]!.close : null;
}

function rangeReturnFromBars(bars: readonly Bar[], range: RangeKey): number {
  const filtered = filterCurveByRange(bars, range);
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

function signedTradeQty(trade: Trade): number {
  const q = Number(trade.quantity);
  if (!Number.isFinite(q)) return 0;
  if (trade.side === "buy" || trade.side === "cover") return q;
  return -q;
}

export function useAttrData(options: { bench?: string; range?: string }): AttrData {
  const portfolioRes = usePortfolio();
  const portfolioId = portfolioRes.portfolio?.portfolioId ?? null;
  const baseCurrency = portfolioRes.portfolio?.baseCurrency ?? "GBP";

  const posRes = useApi<Position[]>(portfolioId ? `/api/portfolio/${encodeURIComponent(portfolioId)}/positions` : null);
  const trRes = useApi<Trade[]>(portfolioId ? `/api/portfolio/${encodeURIComponent(portfolioId)}/trades` : null);
  const benchRes = useApi<{ benchmarks: AttrBenchmark[] }>("/api/attr/benchmarks");

  const savedBenchmarks = useMemo(() => benchRes.data?.benchmarks ?? [], [benchRes.data]);
  const benchmarks = useMemo(() => [...BUILTIN_BENCHMARKS, ...savedBenchmarks], [savedBenchmarks]);

  const rawBench = (options.bench ?? "SPY").trim();
  const selectedBenchmark = useMemo(() => {
    const lower = rawBench.toLowerCase();
    return (
      benchmarks.find(
        (b) => b.name.toLowerCase() === lower || b.benchId.toLowerCase() === lower || b.components[0]?.symbol.toLowerCase() === lower,
      ) ?? BUILTIN_BENCHMARKS[0]!
    );
  }, [benchmarks, rawBench]);

  const rawRange = (options.range ?? "1Y").toUpperCase();
  const range: RangeKey = (RANGE_OPTIONS as readonly string[]).includes(rawRange) ? (rawRange as RangeKey) : "1Y";

  const positions = useMemo(() => posRes.data ?? [], [posRes.data]);
  const trades = useMemo(() => (trRes.data ?? []).filter((t) => t.status === "booked"), [trRes.data]);
  const activePositions = useMemo(() => positions.filter((p) => Number(p.quantity) !== 0), [positions]);

  const priceIds = useMemo(() => activePositions.map((p) => p.securityId), [activePositions]);
  const prices = usePrices(priceIds);

  // Resolve benchmark symbols and load daily history for active positions + benchmark components.
  const [posBars, setPosBars] = useState<Record<string, Bar[]>>({});
  const [benchBars, setBenchBars] = useState<Record<string, Bar[]>>({});
  const [histLoading, setHistLoading] = useState(false);

  const posListingKey = useMemo(
    () =>
      activePositions
        .slice(0, 20)
        .map((p) => `${p.securityId}|${p.exchange}:${p.symbol}`)
        .join(","),
    [activePositions],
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
    const benchSyms = benchKey ? benchKey.split(",").filter(Boolean) : [];
    if (items.length === 0 && benchSyms.length === 0) {
      setPosBars({});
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

    void Promise.all([loadPos, loadBench]).then(([pEntries, bEntries]) => {
      if (cancelled) return;
      const pMap: Record<string, Bar[]> = {};
      for (const [k, bars] of pEntries) pMap[k] = bars;
      const bMap: Record<string, Bar[]> = {};
      for (const [k, bars] of bEntries) bMap[k] = bars;
      setPosBars(pMap);
      setBenchBars(bMap);
      setHistLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [posListingKey, benchKey]);

  const computed = useMemo(() => {
    const sectorMap = selectedBenchmark.sectorMap;

    // 1. Live position snapshots
    let longBase = 0;
    let shortBase = 0;
    const rawSnaps = activePositions.map((p) => {
      const qty = Number(p.quantity);
      const avgCost = Number(p.avgCost);
      const fx = fxToBase(p.currency, baseCurrency, prices.fx);
      const q = prices.quotes[p.securityId];
      const livePx = q && Number.isFinite(Number(q.price)) ? Number(q.price) : avgCost;
      const priceBase = livePx * fx;
      const avgCostBase = avgCost * fx;
      const mv = qty * priceBase;
      if (mv >= 0) longBase += mv;
      else shortBase += Math.abs(mv);
      const bars = posBars[p.securityId] ?? [];
      const periodReturn = rangeReturnFromBars(bars, range);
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
        unrealizedPnlBase: (priceBase - avgCostBase) * qty,
        periodReturn,
        weightNav: 0,
        weightGross: 0,
        sector: sectorMap[p.symbol.toUpperCase()] ?? p.assetClass ?? "Other",
      };
    });

    const netBase = longBase - shortBase;
    const grossBase = longBase + shortBase;
    const navBase = Math.abs(netBase) > 0 ? netBase : grossBase;
    const snapshots: PositionSnapshot[] = rawSnaps.map((s) => ({
      ...s,
      weightNav: navBase !== 0 ? s.marketValueBase / navBase : 0,
      weightGross: grossBase > 0 ? Math.abs(s.marketValueBase) / grossBase : 0,
    }));

    // 2. Date grid from position + benchmark history bars
    const dateSet = new Set<string>();
    for (const bars of Object.values(posBars)) for (const b of bars) dateSet.add(b.date);
    for (const bars of Object.values(benchBars)) for (const b of bars) dateSet.add(b.date);
    const allDates = [...dateSet].sort();
    const dates = filterCurveByRange(
      allDates.map((date) => ({ date })),
      range,
    ).map((x) => x.date);

    // 3. Reconstruct daily exposure timeline & TWR curve
    const tradesAsc = [...trades].sort((a, b) => a.tradeDate.localeCompare(b.tradeDate));
    const hasTrades = tradesAsc.length > 0;
    const posFxBySec: Record<string, number> = {};
    for (const p of positions) posFxBySec[p.securityId] = fxToBase(p.currency, baseCurrency, prices.fx);

    const exposureTimeline: ExposurePoint[] = [];
    const portfolioCurve: CurvePoint[] = [];
    const periodReturns: number[] = [];

    if (dates.length > 0 && (activePositions.length > 0 || hasTrades)) {
      let twrLevel = 100;
      let prevMv: number | null = null;

      for (const d of dates) {
        const qtyBySec: Record<string, number> = {};
        if (hasTrades) {
          for (const t of tradesAsc) {
            if (t.tradeDate > d) break;
            qtyBySec[t.securityId] = (qtyBySec[t.securityId] ?? 0) + signedTradeQty(t);
          }
          // If history predates earliest trade or yields 0 throughout, fall back below only when no holdings on date.
        } else {
          for (const p of activePositions) qtyBySec[p.securityId] = Number(p.quantity);
        }

        let dayLong = 0;
        let dayShort = 0;
        let heldCount = 0;
        for (const [secId, qty] of Object.entries(qtyBySec)) {
          if (Math.abs(qty) < 1e-9) continue;
          const bars = posBars[secId] ?? [];
          const px = lastCloseAtOrBefore(bars, d);
          const pos = positions.find((p) => p.securityId === secId);
          const fallbackPx = pos ? Number(pos.avgCost) : 0;
          const usePx = px !== null && px > 0 ? px : fallbackPx;
          if (!(usePx > 0)) continue;
          const mv = qty * usePx * (posFxBySec[secId] ?? 1);
          if (mv >= 0) dayLong += mv;
          else dayShort += Math.abs(mv);
          heldCount++;
        }

        // If no trades had occurred yet on this date, use static current holdings for preview if date precedes trades.
        if (heldCount === 0 && activePositions.length > 0 && !hasTrades) {
          for (const s of snapshots) {
            if (s.marketValueBase >= 0) dayLong += s.marketValueBase;
            else dayShort += Math.abs(s.marketValueBase);
          }
        }

        const dayNet = dayLong - dayShort;
        const dayGross = dayLong + dayShort;
        const dayNav = dayNet !== 0 ? dayNet : dayGross;
        exposureTimeline.push({ date: d, gross: dayGross, net: dayNet, long: dayLong, short: dayShort, nav: dayNav });

        if (dayNav > 0) {
          if (prevMv !== null && prevMv > 0) {
            const ret = dayNav / prevMv - 1;
            if (Number.isFinite(ret) && Math.abs(ret) < 10) {
              periodReturns.push(ret);
              twrLevel *= 1 + ret;
            }
          }
          prevMv = dayNav;
          portfolioCurve.push({ date: d, value: twrLevel });
        }
      }
    }

    // 4. Benchmark blended curve and component returns
    const benchDates = portfolioCurve.length > 0 ? portfolioCurve.map((p) => p.date) : dates;
    const benchmarkCurve = buildBlendCurve(selectedBenchmark.components, benchBars, benchDates);
    const benchmarkReturnBySymbol: Record<string, number> = {};
    let benchWeightSum = 0;
    let benchRetSum = 0;
    for (const c of selectedBenchmark.components) {
      const sym = c.symbol.toUpperCase();
      const r = rangeReturnFromBars(benchBars[sym] ?? [], range);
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
      const termDate = dates[dates.length - 1] ?? new Date().toISOString().slice(0, 10);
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
    };
  }, [activePositions, positions, trades, posBars, benchBars, prices.quotes, prices.fx, baseCurrency, selectedBenchmark, range]);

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
    ...computed,
  };
}
