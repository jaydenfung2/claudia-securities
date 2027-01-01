import { useEffect, useMemo, useState } from "react";
import { api, priceKeyOf, type FundamentalsResponse, type HistoryResponse, type Listing } from "@shared/api";
import { fetchCboeQuote, usePrices, type FallbackQuote } from "@shared/market";
import {
  buildEquityFactorRow,
  PRESET_UNIVERSES,
  type EquityMeta,
  type PriceBar,
} from "./eqsEngine";
import type { EquityFactorRow } from "./types";

interface SecurityItem {
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  assetClass: string;
  currency: string;
  active: boolean;
}

interface LoadedSymbol {
  meta: EquityMeta;
  listing: Listing | null;
  fa: FundamentalsResponse | null;
  bars: PriceBar[];
  fbQuote: FallbackQuote | null;
}

const CACHE_TTL_MS = 10 * 60_000;
const symbolCache = new Map<string, { at: number; item: LoadedSymbol }>();
const MAX_UNIVERSE = 40;

export function parseSymbols(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\s,;]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean),
    ),
  ].slice(0, MAX_UNIVERSE);
}

async function fetchSymbolData(meta: EquityMeta): Promise<LoadedSymbol> {
  const cached = symbolCache.get(meta.symbol);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return {
      ...cached.item,
      meta: {
        ...cached.item.meta,
        source: meta.source,
        securityId: meta.securityId ?? cached.item.meta.securityId,
      },
    };
  }

  let listing: Listing | null;
  try {
    const listings = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(meta.symbol)}`);
    listing = listings[0] ?? null;
  } catch {
    listing = null;
  }

  const listingId = meta.listingId ?? listing?.listingId ?? null;
  if (!listingId) {
    const fbQuote = await fetchCboeQuote(meta.exchange ? `${meta.exchange}:${meta.symbol}` : meta.symbol);
    const item: LoadedSymbol = { meta, listing, fa: null, bars: [], fbQuote };
    symbolCache.set(meta.symbol, { at: Date.now(), item });
    return item;
  }

  const [faRes, histRes, fbRes] = await Promise.allSettled([
    api.get<FundamentalsResponse>(`/api/fundamentals/${encodeURIComponent(listingId)}`),
    api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(listingId)}`),
    fetchCboeQuote(listingId),
  ]);

  const fa = faRes.status === "fulfilled" ? faRes.value : null;
  const fbQuote = fbRes.status === "fulfilled" ? fbRes.value : null;
  const bars: PriceBar[] =
    histRes.status === "fulfilled"
      ? histRes.value.bars.map((b) => ({ date: b.date, close: b.close }))
      : [];

  const resolvedMeta: EquityMeta = {
    symbol: meta.symbol,
    name: listing?.name ?? meta.name,
    exchange: listing?.exchange ?? meta.exchange,
    listingId,
    securityId: listing?.securityId ?? meta.securityId,
    currency: listing?.currency ?? meta.currency,
    source: meta.source,
  };

  const item: LoadedSymbol = { meta: resolvedMeta, listing, fa, bars, fbQuote };
  symbolCache.set(meta.symbol, { at: Date.now(), item });
  return item;
}

export interface UniverseSelection {
  /** "fund", a preset key in PRESET_UNIVERSES, or "custom". */
  mode: string;
  customSymbols: string;
}

export function resolveUniverseSelection(universeOpt?: string): UniverseSelection {
  if (!universeOpt || universeOpt.trim() === "") {
    return { mode: "AI & Semis", customSymbols: "" };
  }
  const trimmed = universeOpt.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "fund" || lower === "securities" || lower === "book") {
    return { mode: "fund", customSymbols: "" };
  }
  const presetKey = Object.keys(PRESET_UNIVERSES).find((k) => k.toLowerCase() === lower);
  if (presetKey) {
    return { mode: presetKey, customSymbols: "" };
  }
  return { mode: "custom", customSymbols: parseSymbols(trimmed).join(",") };
}

/**
 * Loads fund equities plus optional preset/watchlist/custom ticker symbols,
 * resolves cached SEC EDGAR fundamentals and price history, and overlays live quotes.
 */
export function useEqsData(selection: UniverseSelection): {
  rows: EquityFactorRow[];
  fundCount: number;
  loading: boolean;
  error: string | null;
} {
  const [fundSecurities, setFundSecurities] = useState<SecurityItem[]>([]);
  const [fundLoaded, setFundLoaded] = useState(false);
  const [loaded, setLoaded] = useState<LoadedSymbol[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get<SecurityItem[]>("/api/securities?limit=200")
      .then((items) => {
        if (cancelled) return;
        const equities = items.filter((s) => s.active && (s.assetClass === "equity" || s.assetClass === "etf"));
        setFundSecurities(equities);
        setFundLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setFundSecurities([]);
        setFundLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const metas = useMemo<EquityMeta[]>(() => {
    if (selection.mode === "fund") {
      return fundSecurities.slice(0, MAX_UNIVERSE).map((s) => ({
        symbol: s.symbol.toUpperCase(),
        name: s.name,
        exchange: s.exchange,
        listingId: `${s.exchange}:${s.symbol}`,
        securityId: s.securityId,
        currency: s.currency,
        source: "securities",
      }));
    }

    const preset = PRESET_UNIVERSES[selection.mode];
    const symbols = preset ? [...preset] : parseSymbols(selection.customSymbols);
    const bySymbol = new Map<string, SecurityItem>();
    for (const s of fundSecurities) {
      if (!bySymbol.has(s.symbol.toUpperCase())) bySymbol.set(s.symbol.toUpperCase(), s);
    }

    return symbols.slice(0, MAX_UNIVERSE).map((sym) => {
      const sec = bySymbol.get(sym);
      if (sec) {
        return {
          symbol: sym,
          name: sec.name,
          exchange: sec.exchange,
          listingId: `${sec.exchange}:${sec.symbol}`,
          securityId: sec.securityId,
          currency: sec.currency,
          source: "securities",
        };
      }
      return {
        symbol: sym,
        name: sym,
        exchange: null,
        listingId: null,
        securityId: null,
        currency: null,
        source: preset ? "preset" : "custom",
      };
    });
  }, [selection.mode, selection.customSymbols, fundSecurities]);

  const loadKey = useMemo(
    () => metas.map((m) => `${m.symbol}:${m.listingId ?? ""}:${m.source}`).join("|"),
    [metas],
  );

  useEffect(() => {
    if (selection.mode === "fund" && !fundLoaded) return;
    if (metas.length === 0) {
      setLoaded([]);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    void Promise.all(metas.map((m) => fetchSymbolData(m)))
      .then((items) => {
        if (cancelled) return;
        setLoaded(items);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Could not load universe data.");
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [loadKey, selection.mode, fundLoaded]);

  const priceKeys = useMemo(
    () =>
      loaded
        .map((item) =>
          item.listing
            ? priceKeyOf(item.listing)
            : (item.meta.securityId ?? item.meta.listingId),
        )
        .filter((k): k is string => k !== null),
    [loaded],
  );

  const prices = usePrices(priceKeys);

  const rows = useMemo(
    () =>
      loaded.map((item) => {
        const key = item.listing
          ? priceKeyOf(item.listing)
          : (item.meta.securityId ?? item.meta.listingId);
        const q = key ? prices.quotes[key] : undefined;
        const parsedPx = q ? Number(q.price) : NaN;
        const livePrice =
          Number.isFinite(parsedPx) && parsedPx > 0 ? parsedPx : (item.fbQuote?.price ?? null);
        return buildEquityFactorRow(item.meta, item.fa, livePrice, item.bars);
      }),
    [loaded, prices.quotes],
  );

  return {
    rows,
    fundCount: fundSecurities.length,
    loading: loading || (selection.mode === "fund" && !fundLoaded),
    error,
  };
}
