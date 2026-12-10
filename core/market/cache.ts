/**
 * Small JSON cache for market data. Production uses the Workers Cache API (shared by every
 * request in the data centre); tests and local node use an in-memory Map.
 *
 * Entries are kept for 7 days so a stale copy can be served when the provider or the credit
 * budget fails. Whether a copy is still fresh is decided by the stored fetchedAt + freshSeconds.
 */
export interface JsonCache {
  get<T>(key: string): Promise<T | null>;
  put(key: string, value: unknown, ttlSeconds: number): Promise<void>;
}

/** How long the last good value is kept. */
export const KEEP_SECONDS = 7 * 24 * 3600;

export function createMemoryCache(now: () => number = Date.now): JsonCache {
  const store = new Map<string, { expires: number; json: string }>();
  return {
    async get<T>(key: string): Promise<T | null> {
      const hit = store.get(key);
      if (!hit) return null;
      if (hit.expires <= now()) {
        store.delete(key);
        return null;
      }
      return JSON.parse(hit.json) as T;
    },
    async put(key, value, ttlSeconds) {
      store.set(key, { expires: now() + ttlSeconds * 1000, json: JSON.stringify(value) });
    },
  };
}

/** Workers Cache API with a synthetic https URL as key. Failures read as a miss and never throw. */
export function createWorkersCache(cache: Cache): JsonCache {
  const request = (key: string) => new Request(`https://market-cache.invalid/${encodeURIComponent(key)}`);
  return {
    async get<T>(key: string): Promise<T | null> {
      try {
        const res = await cache.match(request(key));
        return res ? ((await res.json()) as T) : null;
      } catch {
        return null;
      }
    },
    async put(key, value, ttlSeconds) {
      try {
        await cache.put(
          request(key),
          new Response(JSON.stringify(value), {
            headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${ttlSeconds}` },
          }),
        );
      } catch {
        // A cache that cannot be written only costs extra provider calls.
      }
    },
  };
}

/** The Workers default cache when it exists, else an in-memory Map. */
export function createDefaultCache(): JsonCache {
  const store = (globalThis as { caches?: { default?: Cache } }).caches;
  return store?.default ? createWorkersCache(store.default) : createMemoryCache();
}

export interface Stamped<T> {
  value: T;
  /** ms since epoch */
  fetchedAt: number;
  freshSeconds: number;
}

export const isFresh = (s: Stamped<unknown>, nowMs: number): boolean => nowMs < s.fetchedAt + s.freshSeconds * 1000;

export const getStamped = <T>(cache: JsonCache, key: string): Promise<Stamped<T> | null> => cache.get<Stamped<T>>(key);

export const putStamped = <T>(cache: JsonCache, key: string, value: T, freshSeconds: number, nowMs: number): Promise<void> =>
  cache.put(key, { value, fetchedAt: nowMs, freshSeconds } satisfies Stamped<T>, KEEP_SECONDS);

// --------------------------------------------------------------------- freshness

/** Quote of a closed market. */
export const CLOSED_FRESH_SECONDS = 3600;
/** Search results: 24 h per lower-cased query. */
export const SEARCH_FRESH_SECONDS = 24 * 3600;

/**
 * Freshness while a market is open: spread the daily credits over a 390-minute session using 80%
 * of the daily limit, for `n` provider-priced symbols plus FX pairs. Clamped to 1 to 30 minutes.
 */
export function openFreshSeconds(n: number, dailyLimit: number): number {
  const num = 390 * 60 * Math.max(1, n) * 10;
  const den = 8 * Math.max(1, dailyLimit);
  const s = Math.floor((num + den - 1) / den);
  return Math.min(1800, Math.max(60, s));
}
