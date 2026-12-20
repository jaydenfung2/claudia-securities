import { getPlatform } from "@shared/platform";

export interface YahooRawField {
  raw?: number;
  fmt?: string;
}

export interface YahooEarningsHistoryItem {
  epsActual?: YahooRawField;
  epsEstimate?: YahooRawField;
  epsDifference?: YahooRawField;
  surprisePercent?: YahooRawField;
  quarter?: YahooRawField;
  period?: string;
}

export interface YahooEarningsTrendItem {
  period?: string;
  endDate?: string;
  earningsEstimate?: {
    avg?: YahooRawField;
    low?: YahooRawField;
    high?: YahooRawField;
    numberOfAnalysts?: YahooRawField;
  };
  epsRevisions?: {
    upLast30days?: YahooRawField;
    downLast30days?: YahooRawField;
  };
}

export interface YahooOwnershipItem {
  reportDate?: YahooRawField;
  organization?: string;
  pctHeld?: YahooRawField;
  position?: YahooRawField;
  value?: YahooRawField;
  pctChange?: YahooRawField;
}

export interface YahooAssetProfile {
  sector?: string;
  industry?: string;
  country?: string;
  website?: string;
  longBusinessSummary?: string;
}

export interface YahooQuoteSummaryResult {
  assetProfile?: YahooAssetProfile;
  earningsHistory?: { history?: YahooEarningsHistoryItem[] };
  earningsTrend?: { trend?: YahooEarningsTrendItem[] };
  institutionOwnership?: { ownershipList?: YahooOwnershipItem[] };
  defaultKeyStatistics?: {
    sharesOutstanding?: YahooRawField;
    floatShares?: YahooRawField;
    sharesShort?: YahooRawField;
    sharesShortPriorMonth?: YahooRawField;
    sharesShortPreviousMonthDate?: YahooRawField;
    shortRatio?: YahooRawField;
    shortPercentOfFloat?: YahooRawField;
    dateShortInterest?: YahooRawField;
  };
  calendarEvents?: {
    earnings?: {
      earningsDate?: YahooRawField[];
      earningsAverage?: YahooRawField;
    };
    exDividendDate?: YahooRawField;
    dividendDate?: YahooRawField;
  };
}

const TTL_MS = 2 * 60_000;
const PROFILE_TTL_MS = 7 * 24 * 60 * 60_000;
const MODULES = "assetProfile,earningsHistory,earningsTrend,institutionOwnership,defaultKeyStatistics,calendarEvents";
const cache = new Map<string, { at: number; value: YahooQuoteSummaryResult | null }>();
const inflight = new Map<string, Promise<YahooQuoteSummaryResult | null>>();
const profileMemCache = new Map<string, { at: number; value: YahooAssetProfile | null }>();

function normalizeSymbol(raw: string): string | null {
  const s = raw.trim().toUpperCase();
  if (!s || /[:/\s]/.test(s) || !/^[A-Z0-9.-]{1,10}$/.test(s)) return null;
  return s;
}

/**
 * Fetches Yahoo Finance quoteSummary modules for a US symbol via the platform bridge
 * (native.rs or Vite dev proxy manages cookie+crumb). Results are cached for 2 minutes.
 */
export async function fetchYahooQuoteSummary(symbol: string): Promise<YahooQuoteSummaryResult | null> {
  const clean = normalizeSymbol(symbol);
  if (!clean) return null;
  const hit = cache.get(clean);
  if (hit && Date.now() - hit.at <= TTL_MS) return hit.value;
  const existing = inflight.get(clean);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const path = `/v10/finance/quoteSummary/${encodeURIComponent(clean)}?modules=${MODULES}`;
      const res = await getPlatform().external("yahoo", path);
      if (res.status < 200 || res.status >= 300) {
        cache.set(clean, { at: Date.now(), value: null });
        return null;
      }
      const parsed = JSON.parse(res.body) as {
        quoteSummary?: { result?: YahooQuoteSummaryResult[] | null };
      };
      const result = parsed.quoteSummary?.result?.[0] ?? null;
      cache.set(clean, { at: Date.now(), value: result });
      return result;
    } catch {
      return null;
    } finally {
      inflight.delete(clean);
    }
  })();

  inflight.set(clean, promise);
  return promise;
}

/**
 * Fetches Yahoo Finance earnings calendar JSON (translated to POST by native.rs / vite.config.ts).
 */
export async function fetchYahooEarningsCalendar(date: string, end?: string): Promise<unknown | null> {
  const start = date.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return null;
  const endClean = end?.trim();
  const q = endClean && /^\d{4}-\d{2}-\d{2}$/.test(endClean) ? `?date=${start}&end=${endClean}` : `?date=${start}`;
  try {
    const res = await getPlatform().external("yahoo", `/v1/finance/visualization${q}`);
    if (res.status < 200 || res.status >= 300) return null;
    return JSON.parse(res.body) as unknown;
  } catch {
    return null;
  }
}

export async function fetchAssetProfile(symbol: string): Promise<YahooAssetProfile | null> {
  const clean = normalizeSymbol(symbol);
  if (!clean) return null;
  const mem = profileMemCache.get(clean);
  if (mem && Date.now() - mem.at <= PROFILE_TTL_MS) return mem.value;

  const blobKey = `sec/profile/${clean}.json`;
  try {
    const { dbGet, dbPutMany, hasIndexedDb } = await import("@shared/local/db");
    if (hasIndexedDb()) {
      const row = await dbGet<{ key: string; text: string }>("blobs", blobKey);
      if (row?.text) {
        const parsed = JSON.parse(row.text) as { at: number; value: YahooAssetProfile | null };
        if (parsed && typeof parsed.at === "number" && Date.now() - parsed.at <= PROFILE_TTL_MS) {
          profileMemCache.set(clean, parsed);
          return parsed.value;
        }
      }
    }
    const summary = await fetchYahooQuoteSummary(clean);
    const value = summary?.assetProfile ?? null;
    const entry = { at: Date.now(), value };
    profileMemCache.set(clean, entry);
    if (hasIndexedDb() && value) {
      await dbPutMany("blobs", [{ key: blobKey, text: JSON.stringify(entry) }]).catch(() => {});
    }
    return value;
  } catch {
    const summary = await fetchYahooQuoteSummary(clean);
    const value = summary?.assetProfile ?? null;
    profileMemCache.set(clean, { at: Date.now(), value });
    return value;
  }
}

export function clearYahooSummaryCache(): void {
  cache.clear();
  inflight.clear();
  profileMemCache.clear();
}
