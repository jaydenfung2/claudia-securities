import { useEffect, useMemo, useState } from "react";
import { api, priceKeyOf, type Listing } from "@shared/api";
import { fetchCboeQuote, usePrices, type FallbackQuote } from "@shared/market";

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
  const [fallbackQuotes, setFallbackQuotes] = useState<Record<string, FallbackQuote | null>>({});

  useEffect(() => {
    const list = key ? key.split(",") : [];
    if (list.length === 0) {
      setListings({});
      setFallbackQuotes({});
      return;
    }
    let cancelled = false;
    void Promise.all(
      list.map(async (sym): Promise<[string, Listing | null, FallbackQuote | null]> => {
        try {
          const [hits, fb] = await Promise.all([
            api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(sym)}`).catch(() => [] as Listing[]),
            fetchCboeQuote(sym),
          ]);
          return [sym, hits[0] ?? null, fb];
        } catch {
          return [sym, null, null];
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, Listing | null> = {};
      const nextFb: Record<string, FallbackQuote | null> = {};
      for (const [sym, l, fb] of entries) {
        next[sym] = l;
        nextFb[sym] = fb;
      }
      setListings(next);
      setFallbackQuotes(nextFb);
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
      const fb = fallbackQuotes[sym] ?? null;
      if (!l) {
        out[sym] = { price: fb?.price ?? null, currency: fb ? "USD" : null, name: null };
        continue;
      }
      const q = prices.quotes[priceKeyOf(l)];
      const n = q ? Number(q.price) : Number.NaN;
      out[sym] = {
        price: Number.isFinite(n) && n > 0 ? n : (fb?.price ?? null),
        currency: l.currency,
        name: l.name,
      };
    }
    return out;
  }, [listings, fallbackQuotes, prices.quotes]);
}
