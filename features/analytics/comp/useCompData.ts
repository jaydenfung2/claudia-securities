import { useEffect, useMemo, useState } from "react";
import { api, priceKeyOf, type FundamentalsResponse, type Listing } from "@shared/api";
import { usePrices } from "@shared/market";
import { computeCompMetrics, type CompMetrics } from "./compMath";

interface LoadedPeer {
  symbol: string;
  listing: Listing | null;
  fa: FundamentalsResponse | null;
}

/** Loads listings, SEC EDGAR fundamentals and live quotes for a list of ticker symbols. */
export function useCompData(symbols: readonly string[]): { rows: CompMetrics[]; loading: boolean } {
  const key = symbols.join(",");
  const [loaded, setLoaded] = useState<LoadedPeer[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const list = key ? key.split(",").filter(Boolean) : [];
    if (list.length === 0) {
      setLoaded([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void Promise.all(
      list.map(async (symbol): Promise<LoadedPeer> => {
        try {
          const listings = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(symbol)}`);
          const listing = listings[0] ?? null;
          if (!listing) return { symbol, listing: null, fa: null };
          const fa = await api
            .get<FundamentalsResponse>(`/api/fundamentals/${encodeURIComponent(listing.listingId)}`)
            .catch(() => null);
          return { symbol, listing, fa };
        } catch {
          return { symbol, listing: null, fa: null };
        }
      }),
    ).then((items) => {
      if (!cancelled) {
        setLoaded(items);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [key]);

  const priceKeys = useMemo(
    () => loaded.map((p) => (p.listing ? priceKeyOf(p.listing) : null)).filter((k): k is string => k !== null),
    [loaded],
  );
  const prices = usePrices(priceKeys);

  const rows = useMemo(
    () =>
      loaded.map((p) => {
        const q = p.listing ? prices.quotes[priceKeyOf(p.listing)] : undefined;
        const px = q && Number.isFinite(Number(q.price)) ? Number(q.price) : null;
        return computeCompMetrics(p.symbol, p.listing?.name ?? p.symbol, p.fa, px);
      }),
    [loaded, prices.quotes],
  );

  return { rows, loading };
}
