import { fetchYahooQuoteSummary } from "@shared/market/yahooQuoteSummary";
import { getPlatform } from "@shared/platform";
import {
  computeAvgEarningsMove,
  parseCboeAtmStats,
  parseYahooSeries,
  realisedVolSnapshot,
  vrpSpread,
  type CboeAtmStats,
  type DailyPoint,
  type RealisedVolSnapshot,
} from "./volMath";

const CACHE_TTL_MS = 10 * 60_000;
const yahooHistoryCache = new Map<string, { at: number; points: DailyPoint[] }>();
const cboeCache = new Map<string, { at: number; value: CboeAtmStats | null }>();

const US_MICS = new Set(["XNAS", "XNYS", "ARCX", "XASE", "BATS", "IEXG"]);
const NON_US_SUFFIXES = new Set([
  "L", "T", "F", "S", "V", "HK", "TO", "PA", "DE", "AX", "SS", "SZ", "AS", "MI", "MC", "SW", "ST", "OL", "CO", "HE", "KS", "KQ", "TW", "NS", "BO", "SA", "MX", "SI",
]);

export function isUsEquity(symbol: string, exchange?: string): boolean {
  const mic = (exchange ?? "").trim().toUpperCase();
  if (mic) return US_MICS.has(mic);
  const sym = symbol.trim().toUpperCase();
  if (sym.startsWith("^") || sym.includes("=")) return false;
  const parts = sym.split(".");
  if (parts.length > 1) {
    const suffix = parts.at(-1) ?? "";
    if (NON_US_SUFFIXES.has(suffix) || suffix.length !== 1) return false;
  }
  return /^[A-Z0-9.-]{1,10}$/.test(sym);
}

/** Fetches daily historical closes from Yahoo Finance through getPlatform().external("yahoo", ...). */
export async function fetchYahooHistoryPoints(symbol: string, range = "2y"): Promise<DailyPoint[]> {
  const clean = symbol.trim().toUpperCase();
  if (!clean) return [];
  const key = `${clean}|${range}`;
  const hit = yahooHistoryCache.get(key);
  if (hit && Date.now() - hit.at <= CACHE_TTL_MS) return hit.points;

  const path = `/v8/finance/chart/${encodeURIComponent(clean)}?range=${encodeURIComponent(range)}&interval=1d`;
  const res = await getPlatform().external("yahoo", path);
  if (res.status < 200 || res.status >= 300) return [];
  const points = parseYahooSeries(JSON.parse(res.body));
  if (points.length > 0) yahooHistoryCache.set(key, { at: Date.now(), points });
  return points;
}

export interface VolIndicesSnapshot {
  vix: DailyPoint[];
  vix3m: DailyPoint[];
  vvix: DailyPoint[];
  skew: DailyPoint[];
  fetchedAt: string;
}

export async function fetchVolIndices(): Promise<VolIndicesSnapshot> {
  const [vix, vix3m, vvix, skew] = await Promise.all([
    fetchYahooHistoryPoints("^VIX", "2y").catch(() => [] as DailyPoint[]),
    fetchYahooHistoryPoints("^VIX3M", "2y").catch(() => [] as DailyPoint[]),
    fetchYahooHistoryPoints("^VVIX", "2y").catch(() => [] as DailyPoint[]),
    fetchYahooHistoryPoints("^SKEW", "2y").catch(() => [] as DailyPoint[]),
  ]);
  return {
    vix,
    vix3m,
    vvix,
    skew,
    fetchedAt: new Date().toISOString(),
  };
}

/** Fetches Cboe delayed options chain and computes ATM IV + straddle implied move. Returns null if unavailable. */
export async function fetchCboeAtm(symbol: string): Promise<CboeAtmStats | null> {
  const clean = symbol.trim().toUpperCase().replace(/[^A-Z0-9._-]/g, "");
  if (!clean) return null;
  const hit = cboeCache.get(clean);
  if (hit && Date.now() - hit.at <= CACHE_TTL_MS) return hit.value;

  try {
    const res = await getPlatform().external(
      "cboe",
      `/api/global/delayed_quotes/options/${encodeURIComponent(clean)}.json`,
    );
    if (res.status < 200 || res.status >= 300) {
      cboeCache.set(clean, { at: Date.now(), value: null });
      return null;
    }
    const parsed = parseCboeAtmStats(clean, JSON.parse(res.body), Date.now());
    cboeCache.set(clean, { at: Date.now(), value: parsed });
    return parsed;
  } catch {
    return null;
  }
}

export interface BookVolRow {
  symbol: string;
  name: string;
  exchange: string;
  spot: number | null;
  atmIv: number | null;
  expiry: string | null;
  dte: number | null;
  straddlePrice: number | null;
  impliedMove: number | null;
  rv: RealisedVolSnapshot;
  vrp20: number | null;
  vrp60: number | null;
  nextEarningsIso: string | null;
  histEarningsMove: number | null;
  histEarningsCount: number;
  cboeAvailable: boolean;
}

export async function fetchBookSymbolVol(
  symbol: string,
  name: string,
  exchange: string,
): Promise<BookVolRow> {
  const clean = symbol.trim().toUpperCase();
  const [closes, cboe, summary] = await Promise.all([
    fetchYahooHistoryPoints(clean.replace(/\./g, "-"), "2y").catch(() => [] as DailyPoint[]),
    fetchCboeAtm(clean),
    fetchYahooQuoteSummary(clean.replace(/\./g, "-")).catch(() => null),
  ]);

  const rv = realisedVolSnapshot(closes.map((p) => p.close));
  const lastClose = closes.length > 0 ? closes[closes.length - 1]!.close : null;

  const earningsTs = summary?.calendarEvents?.earnings?.earningsDate?.[0]?.raw;
  const nextEarningsIso =
    typeof earningsTs === "number" && Number.isFinite(earningsTs)
      ? new Date(earningsTs * 1000).toISOString()
      : null;

  const histDates = (summary?.earningsHistory?.history ?? [])
    .map((h) => h.quarter?.raw)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
    .map((ts) => new Date(ts * 1000).toISOString().slice(0, 10));
  const histMove = computeAvgEarningsMove(closes, histDates);

  return {
    symbol: clean,
    name,
    exchange,
    spot: cboe?.spot ?? lastClose,
    atmIv: cboe?.atmIv ?? null,
    expiry: cboe?.expiry ?? null,
    dte: cboe?.dte ?? null,
    straddlePrice: cboe?.straddlePrice ?? null,
    impliedMove: cboe?.impliedMove ?? null,
    rv,
    vrp20: vrpSpread(cboe?.atmIv ?? null, rv.rv20),
    vrp60: vrpSpread(cboe?.atmIv ?? null, rv.rv60),
    nextEarningsIso,
    histEarningsMove: histMove.avgAbsMove,
    histEarningsCount: histMove.count,
    cboeAvailable: cboe !== null,
  };
}
