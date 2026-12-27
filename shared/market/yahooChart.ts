import type { Bar } from "@shared/api/market";
import { getPlatform } from "@shared/platform";
import { toYahooSymbol } from "../../core/market/providers/yahoo";

export { toYahooSymbol };

export interface YahooChartPoint {
  date: string;
  close: number;
}

export interface YahooChartResult {
  symbol: string;
  currency: string | null;
  bars: Bar[];
  points: YahooChartPoint[];
  regularMarketPrice: number | null;
  previousClose: number | null;
  fiftyTwoWeekHigh: number | null;
  fiftyTwoWeekLow: number | null;
}

interface RawChartPayload {
  chart?: {
    result?: Array<{
      meta?: {
        symbol?: string;
        currency?: string;
        regularMarketPrice?: number;
        chartPreviousClose?: number;
        previousClose?: number;
        fiftyTwoWeekHigh?: number;
        fiftyTwoWeekLow?: number;
      };
      timestamp?: unknown[];
      indicators?: {
        adjclose?: Array<{ adjclose?: unknown[] }>;
        quote?: Array<{
          open?: unknown[];
          high?: unknown[];
          low?: unknown[];
          close?: unknown[];
          volume?: unknown[];
        }>;
      };
    }> | null;
  };
}

/**
 * Parses a Yahoo Finance `/v8/finance/chart/` payload (JSON string or parsed object)
 * into ascending daily OHLCV bars and close points, deduplicated by UTC YYYY-MM-DD date.
 */
export function parseYahooChartPayload(raw: unknown): YahooChartResult | null {
  let payload: RawChartPayload | null;
  if (typeof raw === "string") {
    try {
      payload = JSON.parse(raw) as RawChartPayload;
    } catch {
      return null;
    }
  } else {
    payload = raw as RawChartPayload | null;
  }

  const result = payload?.chart?.result?.[0];
  if (!result) return null;

  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const quote = result.indicators?.quote?.[0];
  const opens = Array.isArray(quote?.open) ? quote.open : [];
  const highs = Array.isArray(quote?.high) ? quote.high : [];
  const lows = Array.isArray(quote?.low) ? quote.low : [];
  const rawCloses = Array.isArray(quote?.close) ? quote.close : [];
  const adjCloses = Array.isArray(result.indicators?.adjclose?.[0]?.adjclose)
    ? result.indicators!.adjclose![0]!.adjclose!
    : [];
  const volumes = Array.isArray(quote?.volume) ? quote.volume : [];
  const closes = rawCloses.length > 0 ? rawCloses : adjCloses;

  const byDate = new Map<string, { bar: Bar; point: YahooChartPoint }>();
  const len = Math.min(timestamps.length, Math.max(closes.length, adjCloses.length));

  for (let i = 0; i < len; i++) {
    const ts = Number(timestamps[i]);
    const rawClose = Number(rawCloses[i]);
    const adjClose = Number(adjCloses[i]);
    const close = Number.isFinite(rawClose) && rawClose > 0 ? rawClose : adjClose;
    const ptClose = Number.isFinite(adjClose) && adjClose > 0 ? adjClose : close;
    if (!Number.isFinite(ts) || !Number.isFinite(close) || close <= 0) continue;

    const date = new Date(ts * 1000).toISOString().slice(0, 10);
    const o = Number(opens[i]);
    const h = Number(highs[i]);
    const l = Number(lows[i]);
    const v = Number(volumes[i]);
    const open = Number.isFinite(o) && o > 0 ? o : close;
    const high = Number.isFinite(h) && h > 0 ? h : Math.max(open, close);
    const low = Number.isFinite(l) && l > 0 ? l : Math.min(open, close);
    const volume = Number.isFinite(v) && v >= 0 ? v : null;

    byDate.set(date, {
      bar: { date, open, high, low, close, volume },
      point: { date, close: Number.isFinite(ptClose) && ptClose > 0 ? ptClose : close },
    });
  }

  const meta = result.meta;
  const numMeta = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;

  const sorted = [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return {
    symbol: typeof meta?.symbol === "string" ? meta.symbol : "",
    currency: typeof meta?.currency === "string" ? meta.currency : null,
    bars: sorted.map(([, v]) => v.bar),
    points: sorted.map(([, v]) => v.point),
    regularMarketPrice: numMeta(meta?.regularMarketPrice),
    previousClose: numMeta(meta?.previousClose ?? meta?.chartPreviousClose),
    fiftyTwoWeekHigh: numMeta(meta?.fiftyTwoWeekHigh),
    fiftyTwoWeekLow: numMeta(meta?.fiftyTwoWeekLow),
  };
}

/** Parses Yahoo chart JSON into ascending OHLCV bars (uses raw close when available). */
export function parseYahooChartBars(raw: unknown): Bar[] {
  return parseYahooChartPayload(raw)?.bars ?? [];
}

/** Parses Yahoo chart JSON into ascending date/close points (prefers adjusted close when available). */
export function parseYahooChartPoints(raw: unknown): YahooChartPoint[] {
  return parseYahooChartPayload(raw)?.points ?? [];
}

const DEFAULT_TTL_MS = 5 * 60_000;
const chartCache = new Map<string, { at: number; value: YahooChartResult | null }>();
const inflightCharts = new Map<string, Promise<YahooChartResult | null>>();

export function clearYahooChartCache(): void {
  chartCache.clear();
  inflightCharts.clear();
}

export interface FetchYahooChartOptions {
  range?: string;
  ttlMs?: number;
  force?: boolean;
  /** Cache empty/failed responses to avoid hammering unavailable symbols. Defaults to false. */
  cacheEmpty?: boolean;
}

/**
 * Shared TTL-cached, in-flight-deduplicated Yahoo Finance `/v8/finance/chart/` fetcher.
 * Routes all network calls through `getPlatform().external("yahoo", ...)`.
 */
export function fetchYahooChart(
  symbol: string,
  opts: FetchYahooChartOptions = {},
): Promise<YahooChartResult | null> {
  const clean = symbol.trim();
  if (!clean) return Promise.resolve(null);
  const range = opts.range ?? "2y";
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const key = `${clean.toUpperCase()}|${range}`;

  if (!opts.force) {
    const hit = chartCache.get(key);
    if (hit && Date.now() - hit.at <= ttlMs) {
      return Promise.resolve(hit.value);
    }
    const existing = inflightCharts.get(key);
    if (existing) return existing;
  }

  const promise = (async (): Promise<YahooChartResult | null> => {
    try {
      const path = `/v8/finance/chart/${encodeURIComponent(clean)}?range=${encodeURIComponent(range)}&interval=1d`;
      const res = await getPlatform().external("yahoo", path);
      if (res.status < 200 || res.status >= 300) {
        if (opts.cacheEmpty) chartCache.set(key, { at: Date.now(), value: null });
        return null;
      }
      const parsed = parseYahooChartPayload(res.body);
      if (parsed && parsed.bars.length > 0) {
        chartCache.set(key, { at: Date.now(), value: parsed });
        return parsed;
      }
      if (opts.cacheEmpty) chartCache.set(key, { at: Date.now(), value: null });
      return null;
    } catch {
      return null;
    } finally {
      inflightCharts.delete(key);
    }
  })();

  inflightCharts.set(key, promise);
  return promise;
}
