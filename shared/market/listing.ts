import { useCallback, useMemo, useState } from "react";
import { useApi, type ApiError, type Listing } from "@shared/api";

export interface UseListing {
  listings: Listing[] | null;
  /** The chosen listing, else the first active one, else the first. */
  listing: Listing | null;
  choose: (listingId: string) => void;
  /** True when the symbol matches nothing (404 or an empty list). */
  unknown: boolean;
  loading: boolean;
  error: ApiError | null;
  reload: () => void;
}

/** Resolve a ticker (SYMBOL or EXCHANGE:SYMBOL) to its listings. Pass null to wait. */
export function useListing(ticker: string | null): UseListing {
  const path = ticker ? `/api/listings/resolve/${encodeURIComponent(ticker)}` : null;
  const { data, loading, error, reload } = useApi<Listing[]>(path);
  const [picked, setPicked] = useState<{ ticker: string | null; id: string } | null>(null);
  const choose = useCallback((id: string) => setPicked({ ticker, id }), [ticker]);

  const listing = useMemo(() => {
    if (!data || data.length === 0) return null;
    const chosen = picked && picked.ticker === ticker ? data.find((l) => l.listingId === picked.id) : undefined;
    return chosen ?? data.find((l) => l.active) ?? data[0] ?? null;
  }, [data, picked, ticker]);

  const unknown = error?.status === 404 || (data !== null && data.length === 0);
  return { listings: data, listing, choose, unknown, loading, error: unknown && error?.status === 404 ? null : error, reload };
}
