import { useEffect, useMemo, useState } from "react";
import { api, priceKeyOf, type Listing } from "@shared/api";
import { usePrices } from "@shared/market";

export interface LiveQuoteInfo {
  price: number | null;
  currency: string | null;
  name: string | null;
}

/**
 * Resolves listings and subscribes to live quotes via the shared price store.
 */
export function useLivePrices(symbols: readonly string[]): Record<string, LiveQuoteInfo> {
  const key = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))].sort().join(",");
  const [listings, setListings] = useState<Record<string, Listing | null>>({});

  useEffect(() => {
    const list = key ? key.split(",") : [];
    if (list.length === 0) {
      setListings({});
      return;
    }
    let cancelled = false;
    void Promise.all(
      list.map(async (sym): Promise<[string, Listing | null]> => {
        try {
          const hits = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(sym)}`);
          return [sym, hits[0] ?? null];
        } catch {
          return [sym, null];
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, Listing | null> = {};
      for (const [sym, l] of entries) next[sym] = l;
      setListings(next);
    });
    return () => {
      cancelled = true;
    };
  }, [key]);

  const priceKeys = useMemo(
    () =>
      Object.values(listings)
        .filter((l): l is Listing => l !== null)
        .map((l) => priceKeyOf(l)),
    [listings],
  );
  const prices = usePrices(priceKeys);

  return useMemo(() => {
    const out: Record<string, LiveQuoteInfo> = {};
    for (const [sym, l] of Object.entries(listings)) {
      if (!l) {
        out[sym] = { price: null, currency: null, name: null };
        continue;
      }
      const q = prices.quotes[priceKeyOf(l)];
      const n = q ? Number(q.price) : Number.NaN;
      out[sym] = {
        price: Number.isFinite(n) ? n : null,
        currency: l.currency,
        name: l.name,
      };
    }
    return out;
  }, [listings, prices.quotes]);
}
