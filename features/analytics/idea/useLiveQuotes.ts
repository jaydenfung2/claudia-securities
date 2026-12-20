import { useEffect, useMemo, useState } from "react";
import { api, type Listing, type QuotesResponse } from "@shared/api";
import { fetchCboeQuote } from "@shared/market";
import { normalizeSymbol } from "./ideaLib";
import type { LiveQuoteSnapshot } from "./types";

const QUOTE_TTL_MS = 2 * 60_000;
const quoteCache = new Map<string, { at: number; snap: LiveQuoteSnapshot | null }>();

async function resolveListingId(symbol: string): Promise<string | null> {
  try {
    const listings = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(symbol)}`);
    const active = listings.find((l) => l.active) ?? listings[0];
    return active?.listingId ?? null;
  } catch {
    return null;
  }
}

export interface LiveQuotesState {
  quotes: Record<string, LiveQuoteSnapshot>;
  loading: boolean;
  refresh: () => void;
}

/**
 * Resolves live quotes for arbitrary ticker symbols through the terminal's
 * `/api/market/quotes` endpoint with Cboe delayed-quote fallback for US symbols.
 * Gracefully leaves unavailable symbols unpriced without crashing the view.
 */
export function useLiveQuotes(rawSymbols: readonly string[]): LiveQuotesState {
  const key = useMemo(() => {
    const unique = new Set<string>();
    for (const s of rawSymbols) {
      const clean = normalizeSymbol(s);
      if (clean) unique.add(clean);
    }
    return [...unique].sort().join("|");
  }, [rawSymbols]);

  const [quotes, setQuotes] = useState<Record<string, LiveQuoteSnapshot>>({});
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!key) {
      setQuotes({});
      setLoading(false);
      return;
    }
    const symbols = key.split("|");
    let cancelled = false;
    setLoading(true);

    void (async () => {
      const next: Record<string, LiveQuoteSnapshot> = {};
      const stale: string[] = [];

      for (const sym of symbols) {
        const hit = quoteCache.get(sym);
        if (tick === 0 && hit && Date.now() - hit.at <= QUOTE_TTL_MS) {
          if (hit.snap) next[sym] = hit.snap;
        } else {
          stale.push(sym);
        }
      }

      if (stale.length > 0) {
        const resolved = await Promise.all(
          stale.map(async (sym) => ({ sym, listingId: await resolveListingId(sym) })),
        );
        const idEntries = resolved.filter((r): r is { sym: string; listingId: string } => Boolean(r.listingId));

        if (idEntries.length > 0) {
          const ids = idEntries.map((e) => e.listingId);
          for (let i = 0; i < ids.length; i += 100) {
            const slice = ids.slice(i, i + 100);
            try {
              const res = await api.get<QuotesResponse>(
                `/api/market/quotes?ids=${slice.map(encodeURIComponent).join(",")}&base=GBP`,
              );
              for (const entry of idEntries) {
                const q = res.quotes[entry.listingId];
                const px = q ? Number(q.price) : NaN;
                if (q && Number.isFinite(px) && px > 0) {
                  const snap: LiveQuoteSnapshot = {
                    symbol: entry.sym,
                    price: px,
                    currency: q.currency,
                    source: q.source,
                    asOf: q.asOf,
                  };
                  next[entry.sym] = snap;
                  quoteCache.set(entry.sym, { at: Date.now(), snap });
                }
              }
            } catch {
              // Fall through to Cboe delayed quotes for US symbols.
            }
          }
        }

        const stillMissing = stale.filter((sym) => !next[sym]);
        if (stillMissing.length > 0) {
          await Promise.all(
            stillMissing.map(async (sym) => {
              const fallback = await fetchCboeQuote(sym);
              if (fallback && Number.isFinite(fallback.price) && fallback.price > 0) {
                const snap: LiveQuoteSnapshot = {
                  symbol: sym,
                  price: fallback.price,
                  currency: "USD",
                  source: fallback.source,
                  asOf: fallback.asOf,
                };
                next[sym] = snap;
                quoteCache.set(sym, { at: Date.now(), snap });
              } else {
                quoteCache.set(sym, { at: Date.now(), snap: null });
              }
            }),
          );
        }
      }

      if (!cancelled) {
        setQuotes(next);
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [key, tick]);

  return {
    quotes,
    loading,
    refresh: () => setTick((n) => n + 1),
  };
}
