import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type HistoryResponse } from "@shared/api";

const TTL_MS = 10 * 60_000;
const cache = new Map<string, { at: number; data: HistoryResponse }>();

/** Test hook: forget cached histories. */
export function resetHistoryCache(): void {
  cache.clear();
}

export interface UseHistory {
  data: HistoryResponse | null;
  loading: boolean;
  error: ApiError | null;
  /** Fetch again (bypasses the cache), keeping the old data meanwhile. */
  reload: () => void;
}

function fresh(id: string): HistoryResponse | null {
  const hit = cache.get(id);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) {
    cache.delete(id);
    return null;
  }
  return hit.data;
}

/**
 * Daily history for a listingId ("XNAS:NVDA", "FX:GBPUSD"). Responses are cached for 10
 * minutes. A "budget" answer with retryAfterSeconds triggers one automatic reload then.
 */
export function useHistory(listingId: string | null): UseHistory {
  const [state, setState] = useState<{ id: string | null; data: HistoryResponse | null; error: ApiError | null; loading: boolean }>(
    () => ({ id: listingId, data: listingId ? fresh(listingId) : null, error: null, loading: false }),
  );
  const [tick, setTick] = useState(0);
  const skipCache = useRef(false);
  const retried = useRef<string | null>(null);

  useEffect(() => {
    if (listingId === null) {
      setState({ id: null, data: null, error: null, loading: false });
      return;
    }
    const force = skipCache.current;
    skipCache.current = false;
    const cached = force ? null : fresh(listingId);
    if (cached) {
      setState({ id: listingId, data: cached, error: null, loading: false });
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setState((s) => ({ id: listingId, data: s.id === listingId ? s.data : null, error: null, loading: true }));
    api
      .get<HistoryResponse>(`/api/market/history/${encodeURIComponent(listingId)}`)
      .then((data) => {
        if (cancelled) return;
        const retry = data.reason === "budget" && data.retryAfterSeconds ? data.retryAfterSeconds : null;
        // Only a complete answer is worth keeping; a budget answer is retried once instead.
        if (retry === null) cache.set(listingId, { at: Date.now(), data });
        setState({ id: listingId, data, error: null, loading: false });
        if (retry !== null && retried.current !== listingId) {
          retried.current = listingId;
          timer = setTimeout(() => {
            skipCache.current = true;
            setTick((n) => n + 1);
          }, retry * 1000);
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        const error = e instanceof ApiError ? e : new ApiError(0, "error", "Something went wrong.");
        setState((s) => ({ ...s, error, loading: false }));
      });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [listingId, tick]);

  const reload = useCallback(() => {
    skipCache.current = true;
    setTick((n) => n + 1);
  }, []);

  // Never show another listing's data while a new id loads.
  const current = state.id === listingId;
  return { data: current ? state.data : null, loading: current ? state.loading : listingId !== null, error: current ? state.error : null, reload };
}
