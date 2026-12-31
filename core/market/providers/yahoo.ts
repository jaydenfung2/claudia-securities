import type { Bar } from "../../../shared/api/market";
import type { ProviderFxRate, ProviderHistory, ProviderQuote } from "./types";

const YAHOO_BASE = "https://query2.finance.yahoo.com";

const MIC_TO_YAHOO_SUFFIX: Readonly<Record<string, string>> = {
  XLON: ".L",
  XFRA: ".F",
  XETR: ".DE",
  XTSE: ".TO",
  XHKG: ".HK",
  XASX: ".AX",
  XPAR: ".PA",
  XAMS: ".AS",
  XSWX: ".SW",
  XTKS: ".T",
};

const US_MICS = new Set(["XNAS", "XNYS", "ARCX", "XASE", "BATS", "IEXG"]);

/** Maps "<MIC>:<SYMBOL>" to Yahoo Finance's ticker format. */
export function toYahooSymbol(symbol: string, mic: string): string {
  const sym = symbol.trim().toUpperCase();
  const upperMic = mic.trim().toUpperCase();
  if (US_MICS.has(upperMic)) return sym.replace(/\./g, "-");
  if (upperMic === "XLON") {
    let base = sym.endsWith(".L") ? sym.slice(0, -2) : sym;
    base = base.replace(/\.+$/, "").replace(/\./g, "-");
    return `${base}.L`;
  }
  const suffix = MIC_TO_YAHOO_SUFFIX[upperMic];
  if (suffix) {
    if (sym.toUpperCase().endsWith(suffix)) return sym;
    return `${sym}${suffix}`;
  }
  return sym;
}

/** Normalizes Yahoo currency labels (Yahoo returns "GBp" for London pence). */
export function normalizeYahooCurrency(raw: string | undefined | null, fallback: string): string {
  if (!raw) return fallback.toUpperCase();
  if (raw === "GBp" || raw === "GBX") return "GBX";
  return raw.toUpperCase();
}

/** Computes price multiplier and output currency when Yahoo's unit (GBp vs GBP) differs from expected currency. */
export function scaleYahooCurrency(
  yahooRawCcy: string | undefined | null,
  expectedCcy: string,
): { factor: number; currency: string } {
  const exp = expectedCcy.trim().toUpperCase();
  const norm = normalizeYahooCurrency(yahooRawCcy, exp);
  if (norm === "GBX" && exp === "GBP") return { factor: 0.01, currency: "GBP" };
  if (norm === "GBP" && exp === "GBX") return { factor: 100, currency: "GBX" };
  return { factor: 1, currency: norm };
}

function toDecStr(v: unknown, factor = 1): string | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  if (!Number.isFinite(n)) return null;
  const scaled = factor === 1 ? n : n * factor;
  // Avoid scientific notation and noisy float tails.
  const rounded = Number(scaled.toPrecision(10));
  return String(rounded);
}

interface YahooChartPayload {
  chart?: {
    result?: Array<{
      meta?: {
        symbol?: string;
        currency?: string;
        regularMarketPrice?: number;
        chartPreviousClose?: number;
        previousClose?: number;
        regularMarketTime?: number;
        regularMarketDayHigh?: number;
        regularMarketDayLow?: number;
        regularMarketVolume?: number;
        fiftyTwoWeekHigh?: number;
        fiftyTwoWeekLow?: number;
        currentTradingPeriod?: {
          regular?: { start?: number; end?: number };
        };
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
    error?: unknown;
  };
}

function isMarketOpenNow(meta: NonNullable<NonNullable<NonNullable<YahooChartPayload["chart"]>["result"]>[number]["meta"]>, nowMs: number): boolean | null {
  const reg = meta.currentTradingPeriod?.regular;
  if (typeof reg?.start !== "number" || typeof reg?.end !== "number") return null;
  const nowSec = nowMs / 1000;
  return nowSec >= reg.start && nowSec <= reg.end;
}

/** Fetches a single quote from Yahoo Finance v8 chart endpoint. Returns null on any failure. */
export async function fetchYahooQuote(
  symbol: string,
  mic: string,
  expectedCurrency: string,
  fetchFn: typeof fetch,
  nowMs = Date.now(),
): Promise<ProviderQuote | null> {
  const ySym = toYahooSymbol(symbol, mic);
  try {
    const res = await fetchFn(`${YAHOO_BASE}/v8/finance/chart/${encodeURIComponent(ySym)}?range=5d&interval=1d`);
    if (!res.ok) return null;
    const json = (await res.json()) as YahooChartPayload;
    const hit = json.chart?.result?.[0];
    const meta = hit?.meta;
    if (!meta) return null;
    const { factor, currency } = scaleYahooCurrency(meta.currency, expectedCurrency);
    const price = toDecStr(meta.regularMarketPrice, factor);
    if (!price || Number(price) <= 0) return null;

    // Prefer the penultimate daily close for 1-day previousClose when chartPreviousClose spans 5d.
    let prevCloseNum: number | null =
      typeof meta.previousClose === "number" && Number.isFinite(meta.previousClose) ? meta.previousClose : null;
    if (prevCloseNum === null) {
      const closes = (hit?.indicators?.quote?.[0]?.close ?? []).filter((x): x is number => typeof x === "number" && Number.isFinite(x));
      if (closes.length >= 2) prevCloseNum = closes[closes.length - 2] ?? null;
      else if (typeof meta.chartPreviousClose === "number" && Number.isFinite(meta.chartPreviousClose)) prevCloseNum = meta.chartPreviousClose;
    }

    const q0 = hit?.indicators?.quote?.[0];
    const lastIdx = q0?.open ? q0.open.length - 1 : -1;
    const lastOpen = lastIdx >= 0 ? q0?.open?.[lastIdx] : null;

    const asOfSec = typeof meta.regularMarketTime === "number" && Number.isFinite(meta.regularMarketTime) ? meta.regularMarketTime : Math.floor(nowMs / 1000);
    return {
      price,
      previousClose: prevCloseNum !== null ? toDecStr(prevCloseNum, factor) : null,
      currency,
      asOf: new Date(asOfSec * 1000).toISOString(),
      marketOpen: isMarketOpenNow(meta, nowMs),
      detail: {
        open: lastOpen !== null && lastOpen !== undefined ? toDecStr(lastOpen, factor) : null,
        high: toDecStr(meta.regularMarketDayHigh, factor),
        low: toDecStr(meta.regularMarketDayLow, factor),
        volume: toDecStr(meta.regularMarketVolume),
        averageVolume: null,
        week52Low: toDecStr(meta.fiftyTwoWeekLow, factor),
        week52High: toDecStr(meta.fiftyTwoWeekHigh, factor),
      },
    };
  } catch {
    return null;
  }
}

/** Fetches a live FX rate (1 unit `from` in `to`) from Yahoo Finance. Returns null on any failure. */
export async function fetchYahooFx(
  from: string,
  to: string,
  fetchFn: typeof fetch,
  nowMs = Date.now(),
): Promise<ProviderFxRate | null> {
  const f = from.trim().toUpperCase();
  const t = to.trim().toUpperCase();
  if (f === t) return { rate: "1", asOf: new Date(nowMs).toISOString() };
  if (f === "GBX" && t === "GBP") return { rate: "0.01", asOf: new Date(nowMs).toISOString() };
  try {
    const pair = `${f}${t}=X`;
    const res = await fetchFn(`${YAHOO_BASE}/v8/finance/chart/${encodeURIComponent(pair)}?range=5d&interval=1d`);
    if (!res.ok) return null;
    const json = (await res.json()) as YahooChartPayload;
    const meta = json.chart?.result?.[0]?.meta;
    const rate = toDecStr(meta?.regularMarketPrice);
    if (!meta || !rate || Number(rate) <= 0) return null;
    const asOfSec = typeof meta.regularMarketTime === "number" && Number.isFinite(meta.regularMarketTime) ? meta.regularMarketTime : Math.floor(nowMs / 1000);
    return { rate, asOf: new Date(asOfSec * 1000).toISOString() };
  } catch {
    return null;
  }
}

/** Fetches daily OHLCV bars (oldest first) from Yahoo Finance v8 chart endpoint. Returns null on failure. */
export async function fetchYahooHistory(
  yahooSymbol: string,
  fallbackCurrency: string,
  fetchFn: typeof fetch,
  range = "2y",
): Promise<ProviderHistory | null> {
  try {
    const res = await fetchFn(`${YAHOO_BASE}/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?range=${encodeURIComponent(range)}&interval=1d`);
    if (!res.ok) return null;
    const json = (await res.json()) as YahooChartPayload;
    const hit = json.chart?.result?.[0];
    if (!hit) return null;
    const timestamps = hit.timestamp ?? [];
    const q = hit.indicators?.quote?.[0];
    if (!q || timestamps.length === 0) return null;
    const { factor, currency } = scaleYahooCurrency(hit.meta?.currency, fallbackCurrency);
    const scaleNum = (x: number): number => (factor === 1 ? x : Number((x * factor).toPrecision(10)));
    const barsByDate = new Map<string, Bar>();
    for (let i = 0; i < timestamps.length; i++) {
      const ts = timestamps[i];
      const c = q.close?.[i];
      if (typeof ts !== "number" || !Number.isFinite(ts) || typeof c !== "number" || !Number.isFinite(c) || c <= 0) continue;
      const date = new Date(ts * 1000).toISOString().slice(0, 10);
      const o = typeof q.open?.[i] === "number" && Number.isFinite(q.open[i]) ? (q.open[i] as number) : c;
      const h = typeof q.high?.[i] === "number" && Number.isFinite(q.high[i]) ? (q.high[i] as number) : Math.max(o, c);
      const l = typeof q.low?.[i] === "number" && Number.isFinite(q.low[i]) ? (q.low[i] as number) : Math.min(o, c);
      const v = typeof q.volume?.[i] === "number" && Number.isFinite(q.volume[i]) ? (q.volume[i] as number) : null;
      barsByDate.set(date, { date, open: scaleNum(o), high: scaleNum(h), low: scaleNum(l), close: scaleNum(c), volume: v });
    }
    const bars = [...barsByDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    if (bars.length === 0) return null;
    return {
      bars,
      currency,
    };
  } catch {
    return null;
  }
}
