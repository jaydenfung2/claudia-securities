import type { Bar } from "@shared/api";
import { ols } from "@shared/math/linalg";
import { getPlatform } from "@shared/platform";

export type CommodityGroup = "Energy" | "Metals" | "Agriculture";

export interface CommodityDef {
  symbol: string;
  label: string;
  name: string;
  unit: string;
  group: CommodityGroup;
  decimals: number;
}

export const COMMODITY_GROUPS: readonly CommodityGroup[] = ["Energy", "Metals", "Agriculture"];

export const COMMODITY_UNIVERSE: readonly CommodityDef[] = [
  { symbol: "CL=F", label: "WTI", name: "WTI Crude Oil", unit: "USD/bbl", group: "Energy", decimals: 2 },
  { symbol: "BZ=F", label: "BRENT", name: "Brent Crude Oil", unit: "USD/bbl", group: "Energy", decimals: 2 },
  { symbol: "NG=F", label: "NATGAS", name: "Natural Gas", unit: "USD/MMBtu", group: "Energy", decimals: 3 },
  { symbol: "GC=F", label: "GOLD", name: "Gold", unit: "USD/oz", group: "Metals", decimals: 2 },
  { symbol: "SI=F", label: "SILVER", name: "Silver", unit: "USD/oz", group: "Metals", decimals: 3 },
  { symbol: "HG=F", label: "COPPER", name: "Copper", unit: "USD/lb", group: "Metals", decimals: 4 },
  { symbol: "PL=F", label: "PLAT", name: "Platinum", unit: "USD/oz", group: "Metals", decimals: 2 },
  { symbol: "ZC=F", label: "CORN", name: "Corn", unit: "USc/bu", group: "Agriculture", decimals: 2 },
  { symbol: "ZW=F", label: "WHEAT", name: "Wheat", unit: "USc/bu", group: "Agriculture", decimals: 2 },
  { symbol: "ZS=F", label: "SOY", name: "Soybeans", unit: "USc/bu", group: "Agriculture", decimals: 2 },
];

export const BETA_FACTORS = [
  { symbol: "CL=F", label: "WTI" },
  { symbol: "GC=F", label: "Gold" },
  { symbol: "HG=F", label: "Copper" },
] as const;

export type BetaFactorSymbol = (typeof BETA_FACTORS)[number]["symbol"];

export interface CommRatioDef {
  id: string;
  title: string;
  subtitle: string;
  numerator: string;
  denominator: string;
  scale?: number;
  decimals: number;
  tone: "primary" | "secondary" | "muted";
}

export const COMM_RATIOS: readonly CommRatioDef[] = [
  {
    id: "HG/GC",
    title: "Copper / Gold (×1000)",
    subtitle: "Growth & industrial cycle vs safe-haven proxy",
    numerator: "HG=F",
    denominator: "GC=F",
    scale: 1000,
    decimals: 3,
    tone: "primary",
  },
  {
    id: "GC/SI",
    title: "Gold / Silver",
    subtitle: "Defensive precious vs cyclical industrial metal",
    numerator: "GC=F",
    denominator: "SI=F",
    scale: 1,
    decimals: 2,
    tone: "secondary",
  },
  {
    id: "CL/GC",
    title: "Oil / Gold (×100)",
    subtitle: "Energy terms of trade vs monetary store of value",
    numerator: "CL=F",
    denominator: "GC=F",
    scale: 100,
    decimals: 3,
    tone: "muted",
  },
];

interface YahooChartPayload {
  chart?: {
    result?: Array<{
      meta?: {
        symbol?: string;
        currency?: string;
        regularMarketPrice?: number;
        previousClose?: number;
        chartPreviousClose?: number;
        fiftyTwoWeekLow?: number;
        fiftyTwoWeekHigh?: number;
      };
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>;
          high?: Array<number | null>;
          low?: Array<number | null>;
          close?: Array<number | null>;
          volume?: Array<number | null>;
        }>;
      };
    }> | null;
  };
}

export interface ParsedYahooSeries {
  symbol: string;
  currency: string;
  bars: Bar[];
  week52LowMeta: number | null;
  week52HighMeta: number | null;
}

/** Pure parser for Yahoo Finance v8 chart endpoint payloads (oldest bar first). */
export function parseYahooChartBars(raw: unknown): ParsedYahooSeries | null {
  const payload = raw as YahooChartPayload | null;
  const hit = payload?.chart?.result?.[0];
  if (!hit) return null;
  const timestamps = hit.timestamp ?? [];
  const q = hit.indicators?.quote?.[0];
  const byDate = new Map<string, Bar>();
  if (q && timestamps.length > 0) {
    for (let i = 0; i < timestamps.length; i++) {
      const ts = timestamps[i];
      const c = q.close?.[i];
      if (typeof ts !== "number" || !Number.isFinite(ts) || typeof c !== "number" || !Number.isFinite(c) || c <= 0) continue;
      const date = new Date(ts * 1000).toISOString().slice(0, 10);
      const o = typeof q.open?.[i] === "number" && Number.isFinite(q.open[i]) ? (q.open[i] as number) : c;
      const h = typeof q.high?.[i] === "number" && Number.isFinite(q.high[i]) ? (q.high[i] as number) : Math.max(o, c);
      const l = typeof q.low?.[i] === "number" && Number.isFinite(q.low[i]) ? (q.low[i] as number) : Math.min(o, c);
      const v = typeof q.volume?.[i] === "number" && Number.isFinite(q.volume[i]) ? (q.volume[i] as number) : null;
      byDate.set(date, { date, open: o, high: h, low: l, close: c, volume: v });
    }
  }
  const bars = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const loMeta = hit.meta?.fiftyTwoWeekLow;
  const hiMeta = hit.meta?.fiftyTwoWeekHigh;
  return {
    symbol: hit.meta?.symbol ?? "",
    currency: hit.meta?.currency === "GBp" ? "GBX" : (hit.meta?.currency ?? "USD").toUpperCase(),
    bars,
    week52LowMeta: typeof loMeta === "number" && Number.isFinite(loMeta) ? loMeta : null,
    week52HighMeta: typeof hiMeta === "number" && Number.isFinite(hiMeta) ? hiMeta : null,
  };
}

export interface CommodityStats {
  last: number;
  ret1d: number | null;
  ret1w: number | null;
  ret1m: number | null;
  ret3m: number | null;
  retYtd: number | null;
  ret1y: number | null;
  vol20d: number | null;
  vol60d: number | null;
  week52Low: number;
  week52High: number;
  /** Position inside [week52Low, week52High], clamped to [0, 1]. Null if range is zero. */
  week52Pos: number | null;
}

function pctChange(cur: number, prev: number | null | undefined): number | null {
  if (prev === null || prev === undefined || !Number.isFinite(prev) || prev <= 0) return null;
  return ((cur / prev) - 1) * 100;
}

function closeAtOffset(bars: readonly Bar[], daysBack: number): number | null {
  const idx = bars.length - 1 - daysBack;
  return idx >= 0 ? bars[idx]!.close : null;
}

function annualisedVolPct(bars: readonly Bar[], window: number): number | null {
  if (bars.length <= window) return null;
  const slice = bars.slice(bars.length - 1 - window);
  const rets: number[] = [];
  for (let i = 1; i < slice.length; i++) {
    const a = slice[i - 1]!.close;
    const b = slice[i]!.close;
    if (a > 0 && b > 0) rets.push(Math.log(b / a));
  }
  if (rets.length < 2) return null;
  const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
  const ss = rets.reduce((s, x) => s + (x - mean) * (x - mean), 0);
  return Math.sqrt(ss / (rets.length - 1)) * Math.sqrt(252) * 100;
}

/** Computes multi-horizon returns, annualised 20D/60D vol, and 52W range position. */
export function computeCommodityStats(bars: readonly Bar[]): CommodityStats | null {
  if (bars.length === 0) return null;
  const lastBar = bars[bars.length - 1]!;
  const last = lastBar.close;

  const curYear = lastBar.date.slice(0, 4);
  let ytdRef: number | null = null;
  for (let i = bars.length - 1; i >= 0; i--) {
    if (bars[i]!.date.slice(0, 4) < curYear) {
      ytdRef = bars[i]!.close;
      break;
    }
  }
  if (ytdRef === null) {
    const firstCur = bars.find((b) => b.date.slice(0, 4) === curYear);
    if (firstCur && firstCur.date !== lastBar.date) ytdRef = firstCur.close;
  }

  const window52 = bars.slice(-252);
  let week52Low = Infinity;
  let week52High = -Infinity;
  for (const b of window52) {
    const lo = Math.min(b.low, b.close);
    const hi = Math.max(b.high, b.close);
    if (lo < week52Low) week52Low = lo;
    if (hi > week52High) week52High = hi;
  }
  const range = week52High - week52Low;
  const week52Pos = range > 1e-12 ? Math.max(0, Math.min(1, (last - week52Low) / range)) : null;

  return {
    last,
    ret1d: pctChange(last, closeAtOffset(bars, 1)),
    ret1w: pctChange(last, closeAtOffset(bars, 5)),
    ret1m: pctChange(last, closeAtOffset(bars, 21)),
    ret3m: pctChange(last, closeAtOffset(bars, 63)),
    retYtd: pctChange(last, ytdRef),
    ret1y: pctChange(last, closeAtOffset(bars, 252)),
    vol20d: annualisedVolPct(bars, 20),
    vol60d: annualisedVolPct(bars, 60),
    week52Low,
    week52High,
    week52Pos,
  };
}

export interface DateValuePoint {
  date: string;
  value: number;
}

export interface SeriesStats {
  last: number | null;
  mean: number | null;
  std: number | null;
  min: number | null;
  max: number | null;
  zScore: number | null;
  percentile: number | null;
  change1mPct: number | null;
}

/** Date-aligns numerator and denominator bar series and returns scaled ratio points. */
export function alignRatioSeries(
  numerator: readonly { date: string; close: number }[],
  denominator: readonly { date: string; close: number }[],
  scale = 1,
): DateValuePoint[] {
  const denMap = new Map<string, number>();
  for (const d of denominator) {
    if (Number.isFinite(d.close) && d.close > 0) denMap.set(d.date, d.close);
  }
  const out: DateValuePoint[] = [];
  for (const n of numerator) {
    const den = denMap.get(n.date);
    if (den === undefined || !Number.isFinite(n.close) || n.close <= 0) continue;
    out.push({ date: n.date, value: (n.close / den) * scale });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export function computeSeriesStats(points: readonly DateValuePoint[]): SeriesStats {
  const vals = points.map((p) => p.value).filter((v) => Number.isFinite(v));
  const n = vals.length;
  if (n === 0) {
    return { last: null, mean: null, std: null, min: null, max: null, zScore: null, percentile: null, change1mPct: null };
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
  const percentile = (vals.filter((v) => v <= last).length / n) * 100;
  const ref21 = n > 21 ? vals[n - 22]! : vals[0]!;
  const change1mPct = ref21 > 0 ? ((last - ref21) / ref21) * 100 : null;
  return { last, mean, std, min, max, zScore, percentile, change1mPct };
}

export function rangeToDays(range: string): number {
  switch (range.toUpperCase()) {
    case "3M":
      return 63;
    case "6M":
      return 126;
    case "1Y":
      return 252;
    case "2Y":
    default:
      return 504;
  }
}

/** Rebases multiple commodity bar series to 100 over the requested trailing trading-day window. */
export function rebaseSeriesTo100(
  barsBySymbol: Record<string, readonly Bar[]>,
  symbols: readonly string[],
  rangeKey: string,
): { dates: string[]; series: Record<string, Array<{ x: number; y: number; label: string }>> } {
  const maxDays = rangeToDays(rangeKey);
  const maps = new Map<string, Map<string, number>>();
  const allDates = new Set<string>();
  for (const sym of symbols) {
    const bars = (barsBySymbol[sym] ?? []).slice(-maxDays);
    const m = new Map<string, number>();
    for (const b of bars) {
      if (b.close > 0) {
        m.set(b.date, b.close);
        allDates.add(b.date);
      }
    }
    maps.set(sym, m);
  }
  const dates = [...allDates].sort();
  if (dates.length === 0) return { dates: [], series: {} };
  const series: Record<string, Array<{ x: number; y: number; label: string }>> = {};
  for (const sym of symbols) {
    const m = maps.get(sym)!;
    let base: number | null = null;
    const pts: Array<{ x: number; y: number; label: string }> = [];
    for (let i = 0; i < dates.length; i++) {
      const d = dates[i]!;
      const c = m.get(d);
      if (c === undefined) continue;
      if (base === null) base = c;
      pts.push({ x: i, y: (c / base) * 100, label: d });
    }
    if (pts.length > 0) series[sym] = pts;
  }
  return { dates, series };
}

/** Computes simple daily returns keyed by date (oldest-first bars -> date -> r_t). */
export function computeDailyReturnsByDate(bars: readonly Bar[]): Map<string, number> {
  const sorted = [...bars].sort((a, b) => a.date.localeCompare(b.date));
  const out = new Map<string, number>();
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!.close;
    const cur = sorted[i]!.close;
    if (Number.isFinite(prev) && Number.isFinite(cur) && prev > 0 && cur > 0) {
      out.set(sorted[i]!.date, cur / prev - 1);
    }
  }
  return out;
}

export interface FactorBetaStats {
  beta: number;
  se: number;
  tStat: number;
  uniBeta: number;
  uniR2: number;
}

export interface HoldingCommodityBeta {
  n: number;
  alpha: number;
  r2: number;
  adjR2: number;
  factors: Record<BetaFactorSymbol, FactorBetaStats>;
  dominant: BetaFactorSymbol | null;
}

/**
 * Estimates multivariate and univariate OLS betas of a holding against WTI (CL=F),
 * Gold (GC=F), and Copper (HG=F) using shared @shared/math/linalg `ols`.
 */
export function computeCommodityBetas(
  holdingBars: readonly Bar[],
  factorBars: Record<BetaFactorSymbol, readonly Bar[]>,
): HoldingCommodityBeta | null {
  const yMap = computeDailyReturnsByDate(holdingBars);
  const fMaps: Record<BetaFactorSymbol, Map<string, number>> = {
    "CL=F": computeDailyReturnsByDate(factorBars["CL=F"] ?? []),
    "GC=F": computeDailyReturnsByDate(factorBars["GC=F"] ?? []),
    "HG=F": computeDailyReturnsByDate(factorBars["HG=F"] ?? []),
  };

  const dates = [...yMap.keys()].filter(
    (d) => fMaps["CL=F"].has(d) && fMaps["GC=F"].has(d) && fMaps["HG=F"].has(d),
  ).sort();

  if (dates.length < 15) return null;

  const y = dates.map((d) => yMap.get(d)!);
  const cols = BETA_FACTORS.map((f) => dates.map((d) => fMaps[f.symbol].get(d)!));
  const multi = ols(y, cols, true);
  if (!multi) return null;

  const factors = {} as Record<BetaFactorSymbol, FactorBetaStats>;
  let dominant: BetaFactorSymbol | null = null;
  let bestUniR2 = -1;
  BETA_FACTORS.forEach((f, idx) => {
    const uni = ols(y, [cols[idx]!], true);
    const uniR2 = uni?.r2 ?? 0;
    if (uniR2 > bestUniR2) {
      bestUniR2 = uniR2;
      dominant = f.symbol;
    }
    factors[f.symbol] = {
      beta: multi.betas[idx] ?? 0,
      se: multi.se[idx] ?? NaN,
      tStat: multi.tStats[idx] ?? 0,
      uniBeta: uni?.betas[0] ?? 0,
      uniR2,
    };
  });

  return {
    n: multi.n,
    alpha: multi.alpha,
    r2: multi.r2,
    adjR2: multi.adjR2,
    factors,
    dominant,
  };
}

export interface PortfolioExposureSummary {
  coveredWeightPct: number;
  weightedWtiBeta: number;
  weightedGoldBeta: number;
  weightedCopperBeta: number;
  avgR2: number;
  count: number;
}

/** Aggregates NAV-weighted portfolio betas across holdings with valid OLS results. */
export function aggregatePortfolioCommodityExposure(
  rows: ReadonlyArray<{ weightNavPct: number; beta: HoldingCommodityBeta | null }>,
): PortfolioExposureSummary {
  let coveredWeightPct = 0;
  let weightedWtiBeta = 0;
  let weightedGoldBeta = 0;
  let weightedCopperBeta = 0;
  let absWeight = 0;
  let r2Sum = 0;
  let count = 0;

  for (const r of rows) {
    if (!r.beta) continue;
    const w = r.weightNavPct / 100;
    coveredWeightPct += r.weightNavPct;
    weightedWtiBeta += w * r.beta.factors["CL=F"].beta;
    weightedGoldBeta += w * r.beta.factors["GC=F"].beta;
    weightedCopperBeta += w * r.beta.factors["HG=F"].beta;
    absWeight += Math.abs(w);
    r2Sum += r.beta.r2 * Math.abs(w);
    count++;
  }

  return {
    coveredWeightPct,
    weightedWtiBeta,
    weightedGoldBeta,
    weightedCopperBeta,
    avgR2: absWeight > 1e-12 ? r2Sum / absWeight : 0,
    count,
  };
}

const TTL_MS = 10 * 60_000;
const cache = new Map<string, { at: number; value: ParsedYahooSeries }>();

export function clearCommCache(): void {
  cache.clear();
}

/** Fetches Yahoo Finance daily chart bars through the platform external bridge. */
export async function fetchCommoditySeries(symbol: string, range = "2y"): Promise<ParsedYahooSeries | null> {
  const key = `${symbol.toUpperCase()}|${range}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at <= TTL_MS) return hit.value;
  const res = await getPlatform().external(
    "yahoo",
    `/v8/finance/chart/${encodeURIComponent(symbol)}?range=${encodeURIComponent(range)}&interval=1d`,
  );
  if (res.status < 200 || res.status >= 300) return null;
  const parsed = parseYahooChartBars(JSON.parse(res.body));
  if (parsed && parsed.bars.length > 0) cache.set(key, { at: Date.now(), value: parsed });
  return parsed;
}

export interface BreakevenSnapshot {
  valuePct: number;
  prevPct: number | null;
  date: string | null;
}

/** Optional FRED T10YIE 10Y breakeven inflation; silently returns null if unkeyed/error. */
export async function fetchFredBreakeven(): Promise<BreakevenSnapshot | null> {
  try {
    const platform = getPlatform();
    const status = await platform.externalStatus().catch(() => ({ twelvedata: false, fred: false }));
    if (!status.fred) return null;
    const res = await platform.external(
      "fred",
      "/fred/series/observations?series_id=T10YIE&sort_order=desc&limit=10&file_type=json",
    );
    if (res.status < 200 || res.status >= 300) return null;
    const json = JSON.parse(res.body) as { observations?: Array<{ date?: string; value?: string }> };
    const obs = (json.observations ?? []).filter(
      (o) => o.value !== undefined && o.value !== "." && Number.isFinite(Number(o.value)),
    );
    if (obs.length === 0) return null;
    return {
      valuePct: Number(obs[0]!.value),
      prevPct: obs[1] ? Number(obs[1]!.value) : null,
      date: obs[0]!.date ?? null,
    };
  } catch {
    return null;
  }
}
