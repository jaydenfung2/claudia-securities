import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Bar, type HistoryResponse } from "@shared/api";
import { fetchYahooHistory } from "../../../core/market/providers/yahoo";
import { platformFetch } from "@shared/devicedata/platformFetch";

export interface LoadedSeries {
  bars: Bar[];
  fetchedAt: string | null;
  source: string | null;
  stale: boolean;
  error: string | null;
}

const TTL_MS = 10 * 60_000;
const seriesCache = new Map<string, { at: number; value: LoadedSeries }>();
const inflight = new Map<string, Promise<LoadedSeries>>();

export function clearFxSeriesCache(): void {
  seriesCache.clear();
  inflight.clear();
}

function isYahooMacroSymbol(key: string): boolean {
  const up = key.toUpperCase();
  return up === "DX-Y.NYB" || up === "GC=F" || up === "CL=F" || up === "^TNX" || up.includes("=") || up.includes("^") || up.includes(".");
}

async function fetchOneSeries(key: string, force = false): Promise<LoadedSeries> {
  const norm = key.trim().toUpperCase();
  if (!force) {
    const hit = seriesCache.get(norm);
    if (hit && Date.now() - hit.at <= TTL_MS) return hit.value;
    const existing = inflight.get(norm);
    if (existing) return existing;
  }

  const promise = (async (): Promise<LoadedSeries> => {
    try {
      if (isYahooMacroSymbol(norm)) {
        const y = await fetchYahooHistory(norm, "USD", platformFetch, "2y");
        if (!y || y.bars.length === 0) {
          return { bars: [], fetchedAt: null, source: "yahoo", stale: false, error: `No history for ${norm}` };
        }
        const value: LoadedSeries = {
          bars: y.bars,
          fetchedAt: new Date().toISOString(),
          source: "yahoo",
          stale: false,
          error: null,
        };
        seriesCache.set(norm, { at: Date.now(), value });
        return value;
      }

      const listingId = norm.startsWith("FX:") ? norm : `FX:${norm}`;
      const res = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(listingId)}`);
      const value: LoadedSeries = {
        bars: res.bars,
        fetchedAt: res.fetchedAt,
        source: res.source,
        stale: res.stale,
        error: res.bars.length === 0 && res.reason ? res.reason : null,
      };
      if (res.reason !== "budget" && res.bars.length > 0) {
        seriesCache.set(norm, { at: Date.now(), value });
      }
      return value;
    } catch (e) {
      // Fallback directly to Yahoo FX pair chart if local history route fails.
      if (/^[A-Z]{6}$/.test(norm)) {
        const y = await fetchYahooHistory(`${norm}=X`, norm.slice(3), platformFetch, "2y").catch(() => null);
        if (y && y.bars.length > 0) {
          const value: LoadedSeries = {
            bars: y.bars,
            fetchedAt: new Date().toISOString(),
            source: "yahoo",
            stale: false,
            error: null,
          };
          seriesCache.set(norm, { at: Date.now(), value });
          return value;
        }
      }
      return {
        bars: [],
        fetchedAt: null,
        source: null,
        stale: false,
        error: e instanceof Error ? e.message : `Failed loading ${norm}`,
      };
    } finally {
      inflight.delete(norm);
    }
  })();

  inflight.set(norm, promise);
  return promise;
}

export function useFxHistories(symbols: readonly string[]): {
  series: Record<string, LoadedSeries>;
  barsByKey: Record<string, Bar[]>;
  loading: boolean;
  oldestFetchedAt: string | null;
  anyStale: boolean;
  reload: () => void;
} {
  const key = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))].sort().join(",");
  const list = useMemo(() => (key ? key.split(",") : []), [key]);
  const [series, setSeries] = useState<Record<string, LoadedSeries>>({});
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  const forceRef = useRef(false);

  useEffect(() => {
    if (list.length === 0) {
      setSeries({});
      setLoading(false);
      return;
    }
    const force = forceRef.current;
    forceRef.current = false;
    let cancelled = false;
    setLoading(true);

    void Promise.all(list.map(async (sym) => [sym, await fetchOneSeries(sym, force)] as const)).then((entries) => {
      if (cancelled) return;
      const next: Record<string, LoadedSeries> = {};
      for (const [sym, val] of entries) next[sym] = val;
      setSeries(next);
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [list, tick]);

  const barsByKey = useMemo(() => {
    const out: Record<string, Bar[]> = {};
    for (const [k, v] of Object.entries(series)) out[k] = v.bars;
    return out;
  }, [series]);

  const { oldestFetchedAt, anyStale } = useMemo(() => {
    let oldest: string | null = null;
    let stale = false;
    for (const v of Object.values(series)) {
      if (v.stale) stale = true;
      if (v.fetchedAt && (oldest === null || v.fetchedAt < oldest)) oldest = v.fetchedAt;
    }
    return { oldestFetchedAt: oldest, anyStale: stale };
  }, [series]);

  const reload = useCallback(() => {
    forceRef.current = true;
    setTick((n) => n + 1);
  }, []);

  return { series, barsByKey, loading, oldestFetchedAt, anyStale, reload };
}
