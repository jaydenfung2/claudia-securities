import { api, type DirectoryHit } from "@shared/api";

export interface TickerSuggestion {
  symbol: string;
  name: string;
  exchange?: string;
}

/** A search result, as returned by GET /api/securities/search. */
export interface SecurityHit {
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  assetClass: string;
  currency: string;
}

/** One match from GET /api/listings/resolve/:symbol. */
interface ResolvedSecurity {
  symbol: string;
  exchange: string;
  active: boolean;
}

export const MISS_TTL_MS = 60_000;
const MAX_WORD = 40;

/** word -> display symbol (kept for the session) or null with an expiry time. */
const cache = new Map<string, { symbol: string | null; until: number }>();
/** Lookups already in flight, so a word typed twice quickly is one request. */
const inflight = new Map<string, Promise<string | null>>();

/** Test hook: forget everything cached. */
export function clearTickerCache(): void {
  cache.clear();
  inflight.clear();
}

/** Same shape as the search API, for callers that list results (SearchPage). */
export function searchSecurities(q: string, limit = 25): Promise<SecurityHit[]> {
  return api.get<SecurityHit[]>(`/api/securities/search?q=${encodeURIComponent(q)}&limit=${limit}`);
}

/**
 * Is this word a security? Returns its canonical display symbol, or null.
 *
 * Calls /api/listings/resolve (fund securities and the US directory). The word may be SYMBOL or EXCHANGE:SYMBOL. When the
 * symbol exists on several exchanges the API lists them all, active first, and we take
 * the first ACTIVE one (so MSFT on two venues still just sets "MSFT"). A word with only
 * inactive matches is not a ticker. Hits are cached for the session, misses (404) for
 * 60 s so a new security shows up soon. Network or server errors return null and are not
 * cached, so the next try asks again.
 */
export function lookupTicker(word: string): Promise<string | null> {
  const key = word.trim().toUpperCase();
  if (key === "" || key.length > MAX_WORD || key.includes("=")) return Promise.resolve(null);

  const hit = cache.get(key);
  if (hit && (hit.symbol !== null || hit.until > Date.now())) return Promise.resolve(hit.symbol);
  const pending = inflight.get(key);
  if (pending) return pending;

  const request = api
    .get<ResolvedSecurity[]>(`/api/listings/resolve/${encodeURIComponent(key)}`)
    .then((matches) => {
      const symbol = matches.find((m) => m.active)?.symbol ?? null;
      cache.set(key, { symbol, until: symbol === null ? Date.now() + MISS_TTL_MS : Infinity });
      return symbol;
    })
    .catch((e: unknown) => {
      if (typeof e === "object" && e !== null && "status" in e && e.status === 404) {
        cache.set(key, { symbol: null, until: Date.now() + MISS_TTL_MS });
      }
      return null;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, request);
  return request;
}

/**
 * Ticker autocomplete from /api/securities/search (first) and /api/directory/search. The
 * command bar debounces (250 ms) before calling this. One suggestion per symbol (the first
 * wins), max 10, because the bar inserts the bare symbol. A failing source is skipped.
 */
export async function suggestTickers(prefix: string): Promise<TickerSuggestion[]> {
  const q = prefix.trim();
  if (q === "") return [];
  const [own, dir] = await Promise.all([
    searchSecurities(q, 10).catch((): SecurityHit[] => []),
    api
      .get<DirectoryHit[]>(`/api/directory/search?q=${encodeURIComponent(q)}&limit=10`)
      .catch((): DirectoryHit[] => []),
  ]);
  const seen = new Set<string>();
  const out: TickerSuggestion[] = [];
  for (const h of [...own, ...dir]) {
    if (seen.has(h.symbol)) continue;
    seen.add(h.symbol);
    out.push({ symbol: h.symbol, name: h.name, exchange: h.exchange });
    if (out.length === 10) break;
  }
  return out;
}
