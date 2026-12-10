import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./client";
import { useConnectivityStore } from "./connectivity";

export interface ApiResult<T> {
  data: T | null;
  /** ISO UTC time the data last arrived, for the window title bar. */
  updatedAt: string | null;
  loading: boolean;
  error: ApiError | null;
  /** Fetch again, keeping the old data on screen until the new data arrives. */
  reload: () => void;
}

/**
 * GET `path` and keep the result. Pass null to wait (for example until the portfolio id is known).
 * A new path clears the old data; `reload()` keeps it while refetching.
 */
export function useApi<T>(path: string | null): ApiResult<T> {
  const [state, setState] = useState<{ data: T | null; updatedAt: string | null; error: ApiError | null; loading: boolean }>({
    data: null,
    updatedAt: null,
    error: null,
    loading: path !== null,
  });
  const [tick, setTick] = useState(0);
  // Refetch when the connection comes back. Old data stays on screen meanwhile.
  const reconnects = useConnectivityStore((s) => s.reconnects);
  const lastPath = useRef<string | null>(null);

  useEffect(() => {
    if (path === null) {
      lastPath.current = null;
      setState({ data: null, updatedAt: null, error: null, loading: false });
      return;
    }
    let cancelled = false;
    const samePath = lastPath.current === path;
    lastPath.current = path;
    setState((s) => ({ ...s, data: samePath ? s.data : null, error: null, loading: true }));
    api
      .get<T>(path)
      .then((data) => {
        if (!cancelled) setState({ data, updatedAt: new Date().toISOString(), error: null, loading: false });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        const error = e instanceof ApiError ? e : new ApiError(0, "error", "Something went wrong.");
        setState((s) => ({ ...s, error, loading: false }));
      });
    return () => {
      cancelled = true;
    };
  }, [path, tick, reconnects]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { ...state, reload };
}
