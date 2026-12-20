import { useEffect, useMemo, useState } from "react";
import { api, useApi, usePortfolio, type Bar, type HistoryResponse, type Position, type Trade } from "@shared/api";
import { fetchCboeQuote, usePrices } from "@shared/market";
import { evaluatePortfolio } from "@shared/portfolio/valuation";
import type { DailyClosePoint, RiskLimit, RiskPositionInput } from "./types";

const HISTORY_TTL_MS = 10 * 60_000;
const historyCache = new Map<string, { at: number; bars: Bar[] }>();

async function fetchBars(listingId: string): Promise<Bar[]> {
  const hit = historyCache.get(listingId);
  if (hit && Date.now() - hit.at <= HISTORY_TTL_MS) return hit.bars;
  const res = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(listingId)}`);
  if (res.reason !== "budget") {
    historyCache.set(listingId, { at: Date.now(), bars: res.bars });
  }
  return res.bars;
}

export function computeAdv20(bars: readonly Bar[]): number | null {
  const vols = bars
    .map((b) => b.volume)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0)
    .slice(-20);
  if (vols.length === 0) return null;
  let sum = 0;
  for (const v of vols) sum += v;
  return sum / vols.length;
}

export interface RiskDataResult {
  positions: RiskPositionInput[];
  unpricedCount: number;
  navGbp: number;
  returnSeries: Record<string, DailyClosePoint[]>;
  adv20BySymbol: Record<string, number>;
  limits: RiskLimit[];
  loading: boolean;
  historyLoading: boolean;
  error: string | null;
  reloadPositions: () => void;
  reloadLimits: () => void;
}

export function useRiskData(lookbackDays = 252): RiskDataResult {
  const port = usePortfolio();
  const posPath = port.portfolio
    ? `/api/portfolio/${encodeURIComponent(port.portfolio.portfolioId)}/positions`
    : null;
  const trPath = port.portfolio
    ? `/api/portfolio/${encodeURIComponent(port.portfolio.portfolioId)}/trades?limit=200`
    : null;
  const posRes = useApi<Position[]>(posPath);
  const trRes = useApi<Trade[]>(trPath);
  const limitsRes = useApi<{ limits: RiskLimit[] }>("/api/risk/limits");

  const activePositions = useMemo(() => {
    const raw = posRes.data ?? [];
    return raw.filter((p) => {
      const q = Number(p.quantity);
      return Number.isFinite(q) && q !== 0;
    });
  }, [posRes.data]);

  const securityIds = useMemo(() => activePositions.map((p) => p.securityId), [activePositions]);
  const prices = usePrices(securityIds);

  const missingQuoteKey = useMemo(
    () =>
      activePositions
        .filter((p) => {
          const q = prices.quotes[p.securityId];
          const px = q ? Number(q.price) : NaN;
          return !Number.isFinite(px) || px <= 0;
        })
        .map((p) => p.symbol.toUpperCase())
        .sort()
        .join("|"),
    [activePositions, prices.quotes],
  );

  const [cboeQuotes, setCboeQuotes] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!missingQuoteKey) {
      setCboeQuotes({});
      return;
    }
    const symbols = [...new Set(missingQuoteKey.split("|").filter(Boolean))];
    let cancelled = false;
    void Promise.all(
      symbols.map(async (sym) => {
        const cq = await fetchCboeQuote(sym).catch(() => null);
        return [sym, cq && cq.price > 0 ? cq.price : null] as const;
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, number> = {};
      for (const [sym, px] of entries) {
        if (px !== null) next[sym] = px;
      }
      setCboeQuotes(next);
    });
    return () => {
      cancelled = true;
    };
  }, [missingQuoteKey]);

  const { positions, unpricedCount, navGbp } = useMemo(() => {
    const out: RiskPositionInput[] = [];
    let unpriced = 0;
    let totalNet = 0;
    let totalGross = 0;

    for (const p of activePositions) {
      const qty = Number(p.quantity);
      const sym = p.symbol.toUpperCase();
      const quote = prices.quotes[p.securityId];
      const fx = prices.fx[p.currency];
      const fxRate = fx ? Number(fx.rate) : p.currency === "GBP" ? 1 : p.currency === "GBX" ? 0.01 : 1;
      const tdPx = quote ? Number(quote.price) : NaN;
      const avgPx = Number(p.avgCost);
      const priceLocal =
        Number.isFinite(tdPx) && tdPx > 0
          ? tdPx
          : (cboeQuotes[sym] ?? (Number.isFinite(avgPx) && avgPx > 0 ? avgPx : null));

      if (priceLocal === null || !Number.isFinite(priceLocal) || fxRate === null || !Number.isFinite(fxRate)) {
        unpriced += 1;
        continue;
      }

      const marketValueGbp = qty * priceLocal * fxRate;
      totalNet += marketValueGbp;
      totalGross += Math.abs(marketValueGbp);

      out.push({
        symbol: sym,
        name: p.name,
        exchange: p.exchange,
        assetClass: p.assetClass,
        currency: p.currency,
        quantity: qty,
        priceLocal,
        marketValueGbp,
      });
    }

    const val = evaluatePortfolio({
      startingCapital: port.portfolio?.startingCapital ?? "10000",
      baseCurrency: port.portfolio?.baseCurrency ?? "GBP",
      trades: trRes.data ?? [],
      quotes: prices.quotes,
      fx: prices.fx,
    });

    return {
      positions: out,
      unpricedCount: unpriced,
      navGbp: trRes.data && trRes.data.length > 0 ? val.totalNavGbp : totalNet > 0 ? totalNet : totalGross,
    };
  }, [activePositions, prices.quotes, prices.fx, cboeQuotes, port.portfolio?.startingCapital, port.portfolio?.baseCurrency, trRes.data]);

  const listingKey = useMemo(
    () => activePositions.map((p) => `${p.symbol.toUpperCase()}=${p.exchange}:${p.symbol}`).sort().join("|"),
    [activePositions],
  );

  const [barsBySymbol, setBarsBySymbol] = useState<Record<string, Bar[]>>({});
  const [historyLoading, setHistoryLoading] = useState(false);

  useEffect(() => {
    if (!listingKey) {
      setBarsBySymbol({});
      setHistoryLoading(false);
      return;
    }
    const pairs = listingKey.split("|").map((item) => {
      const idx = item.indexOf("=");
      return { symbol: item.slice(0, idx), listingId: item.slice(idx + 1) };
    });

    let cancelled = false;
    setHistoryLoading(true);
    void Promise.all(
      pairs.map(async ({ symbol, listingId }) => {
        try {
          const bars = await fetchBars(listingId);
          return [symbol, bars] as const;
        } catch {
          return [symbol, []] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, Bar[]> = {};
      for (const [sym, bars] of entries) next[sym] = [...bars];
      setBarsBySymbol(next);
      setHistoryLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [listingKey]);

  const { returnSeries, adv20BySymbol } = useMemo(() => {
    const series: Record<string, DailyClosePoint[]> = {};
    const adv: Record<string, number> = {};
    const take = Math.max(10, lookbackDays) + 1;

    for (const p of activePositions) {
      const sym = p.symbol.toUpperCase();
      const bars = barsBySymbol[sym] ?? [];
      if (bars.length > 0) {
        series[sym] = bars.slice(-take).map((b) => ({ date: b.date, close: b.close }));
        const barAdv = computeAdv20(bars);
        if (barAdv !== null) adv[sym] = barAdv;
      }
      if (adv[sym] === undefined) {
        const quoteAvg = Number(prices.quotes[p.securityId]?.detail?.averageVolume ?? NaN);
        if (Number.isFinite(quoteAvg) && quoteAvg > 0) adv[sym] = quoteAvg;
      }
    }

    return { returnSeries: series, adv20BySymbol: adv };
  }, [activePositions, barsBySymbol, lookbackDays, prices.quotes]);

  const error = port.error?.message ?? posRes.error?.message ?? null;
  const loading = port.loading || (posRes.loading && !posRes.data);

  return {
    positions,
    unpricedCount,
    navGbp,
    returnSeries,
    adv20BySymbol,
    limits: limitsRes.data?.limits ?? [],
    loading,
    historyLoading,
    error,
    reloadPositions: posRes.reload,
    reloadLimits: limitsRes.reload,
  };
}

export function fmtGbp(val: number | null, signed = false): string {
  if (val === null || !Number.isFinite(val)) return "—";
  const abs = Math.abs(val);
  const body = `£${abs.toLocaleString("en-GB", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  if (val < 0) return `−${body}`;
  return signed && val > 0 ? `+${body}` : body;
}

export function fmtPct(val: number | null, digits = 2, signed = false): string {
  if (val === null || !Number.isFinite(val)) return "—";
  const text = `${Math.abs(val).toFixed(digits)}%`;
  if (val < 0) return `−${text}`;
  return signed && val > 0 ? `+${text}` : text;
}
