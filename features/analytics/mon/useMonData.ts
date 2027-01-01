import { useEffect, useMemo, useState } from "react";
import { api, loadPortfolio, priceKeyOf, type Bar, type HistoryResponse, type Listing, type Position } from "@shared/api";
import { fetchCboeQuote, usePrices, type FallbackQuote } from "@shared/market";
import { buildMonRow, PRESET_LISTS } from "./monMath";
import type { MonList, MonRow } from "./types";

interface LoadedTicker {
  symbol: string;
  listing: Listing | null;
  bars: Bar[];
  fbQuote: FallbackQuote | null;
}

const HISTORY_TTL_MS = 5 * 60_000;
const historyCache = new Map<string, { at: number; bars: Bar[] }>();

async function loadBars(listingId: string): Promise<Bar[]> {
  const hit = historyCache.get(listingId);
  if (hit && Date.now() - hit.at <= HISTORY_TTL_MS) return hit.bars;
  try {
    const res = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(listingId)}`);
    historyCache.set(listingId, { at: Date.now(), bars: res.bars });
    return res.bars;
  } catch {
    return [];
  }
}

export interface ActiveWatchlist {
  name: string;
  symbols: string[];
  saved: MonList | null;
}

/** Resolves the active watchlist from options.list, saved D1 lists, or built-in presets. */
export function resolveActiveList(
  savedLists: readonly MonList[],
  listOption: string | undefined,
  ticker: string | null,
): ActiveWatchlist {
  if (listOption) {
    const lower = listOption.trim().toLowerCase();
    const matchSaved = savedLists.find((l) => l.name.toLowerCase() === lower || l.listId === listOption);
    if (matchSaved) return { name: matchSaved.name, symbols: matchSaved.symbols, saved: matchSaved };
    const presetKey = Object.keys(PRESET_LISTS).find((k) => k.toLowerCase() === lower);
    if (presetKey) {
      return { name: presetKey, symbols: [...(PRESET_LISTS[presetKey] ?? [])], saved: null };
    }
  }
  const firstSaved = savedLists[0];
  if (firstSaved) return { name: firstSaved.name, symbols: firstSaved.symbols, saved: firstSaved };
  const base = [...(PRESET_LISTS["Core"] ?? [])];
  if (ticker && !base.includes(ticker.toUpperCase())) {
    return { name: "Core", symbols: [ticker.toUpperCase(), ...base], saved: null };
  }
  return { name: "Core", symbols: base, saved: null };
}

/** Loads listings, live quotes, daily history (cached), and optional portfolio positions for watchlist rows. */
export function useMonData(symbols: readonly string[]): { rows: MonRow[]; loading: boolean; updatedAt: string | null } {
  const key = symbols.join(",");
  const [loaded, setLoaded] = useState<LoadedTicker[]>([]);
  const [posMap, setPosMap] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadPortfolio()
      .then((p) => api.get<Position[]>(`/api/portfolio/${encodeURIComponent(p.portfolioId)}/positions`))
      .then((positions) => {
        if (cancelled) return;
        const next: Record<string, number> = {};
        for (const pos of positions) {
          const qty = Number(pos.quantity);
          if (Number.isFinite(qty) && qty !== 0) {
            next[pos.symbol.toUpperCase()] = Math.abs(qty);
          }
        }
        setPosMap(next);
      })
      .catch(() => {
        if (!cancelled) setPosMap({});
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const list = key ? key.split(",").filter(Boolean) : [];
    if (list.length === 0) {
      setLoaded([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    // Show placeholder symbol rows immediately instead of rendering 0 tickers during network fetch.
    setLoaded((prev) => {
      const bySym = new Map(prev.map((item) => [item.symbol, item]));
      return list.map((symbol) => bySym.get(symbol) ?? { symbol, listing: null, bars: [], fbQuote: null });
    });
    void Promise.all(
      list.map(async (symbol): Promise<LoadedTicker> => {
        try {
          const listings = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(symbol)}`).catch(() => [] as Listing[]);
          const listing = listings[0] ?? null;
          if (!listing) {
            const fbQuote = await fetchCboeQuote(symbol);
            return { symbol, listing: null, bars: [], fbQuote };
          }
          const [bars, fbQuote] = await Promise.all([
            loadBars(listing.listingId),
            fetchCboeQuote(listing.listingId),
          ]);
          return { symbol, listing, bars, fbQuote };
        } catch {
          return { symbol, listing: null, bars: [], fbQuote: null };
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
    () => loaded.map((item) => (item.listing ? priceKeyOf(item.listing) : null)).filter((k): k is string => k !== null),
    [loaded],
  );
  const prices = usePrices(priceKeys);

  const rows = useMemo(
    () =>
      loaded.map((item) => {
        const quote = item.listing ? prices.quotes[priceKeyOf(item.listing)] : undefined;
        const syntheticQuote =
          !quote && item.fbQuote
            ? {
                price: String(item.fbQuote.price),
                previousClose: item.fbQuote.prevClose !== null ? String(item.fbQuote.prevClose) : null,
                change:
                  item.fbQuote.prevClose !== null
                    ? String(item.fbQuote.price - item.fbQuote.prevClose)
                    : null,
                changePct: item.fbQuote.changePct !== null ? String(item.fbQuote.changePct) : null,
                currency: item.listing?.currency ?? "USD",
                asOf: item.fbQuote.asOf,
                stale: false,
                source: "cboe" as const,
                detail: {
                  open: null,
                  high: item.fbQuote.high !== null ? String(item.fbQuote.high) : null,
                  low: item.fbQuote.low !== null ? String(item.fbQuote.low) : null,
                  volume: item.fbQuote.volume !== null ? String(item.fbQuote.volume) : null,
                  averageVolume: null,
                  week52Low: item.fbQuote.week52Low !== null ? String(item.fbQuote.week52Low) : null,
                  week52High: item.fbQuote.week52High !== null ? String(item.fbQuote.week52High) : null,
                },
              }
            : quote;
        const px = syntheticQuote
          ? Number(syntheticQuote.price)
          : (item.bars[item.bars.length - 1]?.close ?? null);
        const qty = posMap[item.symbol.toUpperCase()] ?? null;
        const marketValue = qty !== null && px !== null && Number.isFinite(px) ? Math.abs(qty * px) : null;
        return buildMonRow({
          symbol: item.symbol,
          listingId: item.listing?.listingId ?? null,
          name: item.listing?.name ?? item.symbol,
          currency: item.listing?.currency ?? "USD",
          quote: syntheticQuote as typeof quote,
          bars: item.bars,
          marketValue,
        });
      }),
    [loaded, prices.quotes, posMap],
  );

  const updatedAt = useMemo(() => {
    let latest: string | null = null;
    for (const k of priceKeys) {
      const ts = prices.quotes[k]?.asOf;
      if (ts && (!latest || ts > latest)) latest = ts;
    }
    return latest;
  }, [priceKeys, prices.quotes]);

  return { rows, loading, updatedAt };
}
