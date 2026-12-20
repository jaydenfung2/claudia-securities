import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "./client";

/** One row of GET /api/portfolio. Only the fields the terminal needs are named. */
export interface Portfolio {
  portfolioId: string;
  name: string;
  baseCurrency: string;
  strategy?: string | null;
  startingCapital?: string;
  inceptionDate?: string | null;
  benchmarkSymbol?: string;
  version?: number;
}

let cached: Promise<Portfolio> | null = null;
const listeners = new Set<() => void>();

/** The one fund. Fetched once per session and shared; a failure is not cached. */
export function loadPortfolio(): Promise<Portfolio> {
  if (!cached) {
    const request = api.get<Portfolio[]>("/api/portfolio").then((rows) => {
      const first = rows[0];
      if (!first) throw new ApiError(404, "not_found", "No portfolio is set up.");
      return first;
    });
    cached = request;
    request.catch(() => {
      if (cached === request) cached = null;
    });
  }
  return cached;
}

/** Test hook: forget the cached portfolio. */
export function clearPortfolioCache(): void {
  cached = null;
}

/** Drops the cached portfolio and notifies every mounted usePortfolio() hook to reload. */
export function refreshPortfolio(): void {
  cached = null;
  for (const fn of listeners) fn();
}

export interface PortfolioResult {
  portfolio: Portfolio | null;
  loading: boolean;
  error: ApiError | null;
  retry: () => void;
}

export function usePortfolio(): PortfolioResult {
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const onRefresh = () => setTick((n) => n + 1);
    listeners.add(onRefresh);
    return () => {
      listeners.delete(onRefresh);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    loadPortfolio().then(
      (p) => {
        if (!cancelled) setPortfolio(p);
      },
      (e: unknown) => {
        if (!cancelled) setError(e instanceof ApiError ? e : new ApiError(0, "error", "Something went wrong."));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [tick]);

  const retry = useCallback(() => {
    cached = null;
    setTick((n) => n + 1);
  }, []);
  return { portfolio, loading: portfolio === null && error === null, error, retry };
}
