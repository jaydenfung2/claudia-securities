import { useCallback, useEffect, useMemo, useState } from "react";
import { useApi, usePortfolio, type Position } from "@shared/api";
import { getPlatform } from "@shared/platform";
import { parseYahooChart, type DailyPoint } from "./corrMath";

export interface AnchorAsset {
  label: string;
  yahooSymbol: string;
  description: string;
}

export const MACRO_ANCHORS: readonly AnchorAsset[] = [
  { label: "SPY", yahooSymbol: "SPY", description: "US Equities (S&P 500)" },
  { label: "TLT", yahooSymbol: "TLT", description: "20Y+ US Treasuries" },
  { label: "GBPUSD", yahooSymbol: "GBPUSD=X", description: "GBP/USD FX" },
  { label: "GC=F", yahooSymbol: "GC=F", description: "Gold Futures" },
];

const MIC_TO_YAHOO_SUFFIX: Readonly<Record<string, string>> = {
  XLON: ".L",
  XFRA: ".F",
  XETR: ".DE",
  XTSE: ".TO",
  XHKG: ".HK",
  XASX: ".AX",
  XPAR: ".PA",
  XAMS: ".AS",
  XSWX: ".SW",
  XTKS: ".T",
};

const US_MICS = new Set(["XNAS", "XNYS", "ARCX", "XASE", "BATS", "IEXG"]);
const CACHE_TTL_MS = 10 * 60_000;
const MAX_HOLDINGS = 16;

const seriesCache = new Map<string, { at: number; points: DailyPoint[] }>();

function toYahooTicker(symbol: string, exchange: string): string {
  const sym = symbol.trim().toUpperCase();
  const mic = exchange.trim().toUpperCase();
  if (US_MICS.has(mic)) return sym.replace(/\./g, "-");
  const suffix = MIC_TO_YAHOO_SUFFIX[mic];
  if (suffix && !sym.endsWith(suffix)) return `${sym}${suffix}`;
  return sym;
}

async function fetchYahooSeries(yahooSymbol: string, range = "2y"): Promise<DailyPoint[]> {
  const key = `${yahooSymbol}|${range}`;
  const hit = seriesCache.get(key);
  if (hit && Date.now() - hit.at <= CACHE_TTL_MS) return hit.points;

  const path = `/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?range=${encodeURIComponent(range)}&interval=1d`;
  const res = await getPlatform().external("yahoo", path);
  if (res.status < 200 || res.status >= 300) return [];
  const points = parseYahooChart(JSON.parse(res.body));
  if (points.length > 0) seriesCache.set(key, { at: Date.now(), points });
  return points;
}

export interface CorrUniverseData {
  seriesBySymbol: Record<string, DailyPoint[]>;
  loadedSymbols: string[];
  holdingSymbols: string[];
  anchorLabels: string[];
  loading: boolean;
  error: string | null;
  fetchedAt: string | null;
  reload: () => void;
}

export function useCorrUniverse(includeAnchors = true): CorrUniverseData {
  const port = usePortfolio();
  const posPath = port.portfolio
    ? `/api/portfolio/${encodeURIComponent(port.portfolio.portfolioId)}/positions`
    : null;
  const posRes = useApi<Position[]>(posPath);

  const holdings = useMemo(() => {
    const active = (posRes.data ?? []).filter((p) => {
      const q = Number(p.quantity);
      return Number.isFinite(q) && q !== 0 && p.exchange !== "CASH";
    });
    const seen = new Set<string>();
    const out: Array<{ label: string; yahooSymbol: string }> = [];
    for (const p of active) {
      const sym = p.symbol.trim().toUpperCase();
      if (!sym || seen.has(sym)) continue;
      seen.add(sym);
      out.push({ label: sym, yahooSymbol: toYahooTicker(sym, p.exchange) });
      if (out.length >= MAX_HOLDINGS) break;
    }
    return out;
  }, [posRes.data]);

  const universe = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ label: string; yahooSymbol: string }> = [];
    for (const h of holdings) {
      if (seen.has(h.label)) continue;
      seen.add(h.label);
      list.push(h);
    }
    if (includeAnchors) {
      for (const a of MACRO_ANCHORS) {
        if (seen.has(a.label)) continue;
        seen.add(a.label);
        list.push({ label: a.label, yahooSymbol: a.yahooSymbol });
      }
    }
    return list;
  }, [holdings, includeAnchors]);

  const universeKey = useMemo(
    () => universe.map((u) => `${u.label}=${u.yahooSymbol}`).join("|"),
    [universe],
  );

  const [seriesBySymbol, setSeriesBySymbol] = useState<Record<string, DailyPoint[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const reload = useCallback(() => {
    seriesCache.clear();
    posRes.reload();
    setNonce((n) => n + 1);
  }, [posRes.reload]);

  useEffect(() => {
    if (universe.length === 0) {
      setSeriesBySymbol({});
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all(
      universe.map(async (u) => {
        try {
          const pts = await fetchYahooSeries(u.yahooSymbol, "2y");
          return [u.label, pts] as const;
        } catch {
          return [u.label, [] as DailyPoint[]] as const;
        }
      }),
    )
      .then((entries) => {
        if (cancelled) return;
        const next: Record<string, DailyPoint[]> = {};
        for (const [label, pts] of entries) {
          if (pts.length > 0) next[label] = pts;
        }
        setSeriesBySymbol(next);
        setFetchedAt(new Date().toISOString());
        if (Object.keys(next).length === 0) {
          setError("Could not load daily return history from Yahoo Finance.");
        }
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Failed to load correlation history.");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [universeKey, nonce]);

  return {
    seriesBySymbol,
    loadedSymbols: Object.keys(seriesBySymbol),
    holdingSymbols: holdings.map((h) => h.label),
    anchorLabels: includeAnchors ? MACRO_ANCHORS.map((a) => a.label) : [],
    loading: port.loading || (posRes.loading && !posRes.data) || loading,
    error: port.error?.message ?? posRes.error?.message ?? error,
    fetchedAt,
    reload,
  };
}
