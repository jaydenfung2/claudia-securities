/**
 * Small JSON cache interface for market data, used by the device data layer (shared/devicedata).
 * An in-memory Map implementation is kept for tests.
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

/**
 * Freshness while a market is open: spread the daily credits over a 390-minute session using 70%
 * of the daily limit, for `n` provider-priced symbols plus FX pairs. Clamped to 1 to 30 minutes.
 */
export function openFreshSeconds(n: number, dailyLimit: number): number {
  const num = 390 * 60 * Math.max(1, n) * 10;
  const den = 7 * Math.max(1, dailyLimit);
  const s = Math.floor((num + den - 1) / den);
  return Math.min(1800, Math.max(60, s));
}
