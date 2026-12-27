import { useEffect, useMemo, useState } from "react";
import { api, priceKeyOf, type FundamentalsResponse, type HistoryResponse, type Listing } from "@shared/api";
import { fetchCboeQuote, fetchTreasuryCsvRows, usePrices, type FallbackQuote } from "@shared/market";
import { computeBeta, defaultAssumptionsFromFundamentals, priceSeriesToReturns } from "./dcfMath";
import type { DcfAssumptions, SavedDcfModel } from "./types";

const DEFAULT_RISK_FREE_PCT = 4.25;

async function fetchRiskFreeRate10Y(): Promise<{ rate: number; live: boolean }> {
  try {
    const rows = await fetchTreasuryCsvRows();
    const tenYr = rows.find((r) => r.rates["10Y"] !== undefined)?.rates["10Y"];
    if (tenYr !== undefined && Number.isFinite(tenYr) && tenYr > 0) {
      return { rate: tenYr, live: true };
    }
  } catch {
    // Graceful fallback when Treasury endpoint is unreachable.
  }
  return { rate: DEFAULT_RISK_FREE_PCT, live: false };
}

function alignDailyReturns(assetBars: HistoryResponse["bars"], benchBars: HistoryResponse["bars"]): { asset: number[]; bench: number[] } {
  const benchByDate = new Map<string, number>();
  for (const b of benchBars) {
    if (Number.isFinite(b.close) && b.close > 0) benchByDate.set(b.date, b.close);
  }
  const assetCloses: number[] = [];
  const benchCloses: number[] = [];
  for (const a of assetBars) {
    const bc = benchByDate.get(a.date);
    if (bc !== undefined && Number.isFinite(a.close) && a.close > 0) {
      assetCloses.push(a.close);
      benchCloses.push(bc);
    }
  }
  // Use most recent ~252 trading days for 1-year daily beta.
  const sliceStart = Math.max(0, assetCloses.length - 253);
  return {
    asset: priceSeriesToReturns(assetCloses.slice(sliceStart)),
    bench: priceSeriesToReturns(benchCloses.slice(sliceStart)),
  };
}

export interface DcfLoadedData {
  symbol: string;
  listing: Listing | null;
  fa: FundamentalsResponse | null;
  livePrice: number | null;
  week52Low: number | null;
  week52High: number | null;
  riskFreePct: number;
  riskFreeLive: boolean;
  beta: number;
  betaComputed: boolean;
  seeded: DcfAssumptions;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/** Loads listing, SEC EDGAR fundamentals, live quote, optional 52W range, beta vs SPY, and 10Y Treasury yield. */
export function useDcfData(symbol: string | null): DcfLoadedData {
  const normalized = (symbol ?? "NVDA").trim().toUpperCase();
  const [tick, setTick] = useState(0);
  const [listing, setListing] = useState<Listing | null>(null);
  const [fa, setFa] = useState<FundamentalsResponse | null>(null);
  const [riskFree, setRiskFree] = useState<{ rate: number; live: boolean }>({ rate: DEFAULT_RISK_FREE_PCT, live: false });
  const [betaState, setBetaState] = useState<{ value: number; computed: boolean }>({ value: 1.1, computed: false });
  const [cboeQuote, setCboeQuote] = useState<FallbackQuote | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const load = async () => {
      try {
        const rfPromise = fetchRiskFreeRate10Y();
        const listings = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(normalized)}`);
        const first = listings[0] ?? null;
        if (cancelled) return;
        setListing(first);

        const [faRes, rfRes, spyHist, assetHist, fbQuote] = await Promise.all([
          first
            ? api.get<FundamentalsResponse>(`/api/fundamentals/${encodeURIComponent(first.listingId)}`).catch(() => null)
            : Promise.resolve(null),
          rfPromise,
          api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent("ARCX:SPY")}`).catch(() => null),
          first
            ? api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(first.listingId)}`).catch(() => null)
            : Promise.resolve(null),
          fetchCboeQuote(first ? first.listingId : normalized),
        ]);

        if (cancelled) return;
        setFa(faRes);
        setRiskFree(rfRes);
        setCboeQuote(fbQuote);

        if (spyHist?.bars.length && assetHist?.bars.length) {
          const aligned = alignDailyReturns(assetHist.bars, spyHist.bars);
          const computed = aligned.asset.length >= 20 ? computeBeta(aligned.asset, aligned.bench) : null;
          if (computed !== null && Number.isFinite(computed) && computed > 0.1 && computed < 4.0) {
            setBetaState({ value: Number(computed.toFixed(2)), computed: true });
          } else {
            setBetaState({ value: 1.1, computed: false });
          }
        } else {
          setBetaState({ value: 1.1, computed: false });
        }
        setLoading(false);
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Could not load ticker data.");
        setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [normalized, tick]);

  const priceKeys = useMemo(() => (listing ? [priceKeyOf(listing)] : []), [listing]);
  const prices = usePrices(priceKeys);
  const quote = listing ? prices.quotes[priceKeyOf(listing)] : undefined;

  const livePrice =
    quote && Number.isFinite(Number(quote.price)) && Number(quote.price) > 0
      ? Number(quote.price)
      : cboeQuote?.price ?? null;
  const week52Low =
    quote?.detail?.week52Low && Number.isFinite(Number(quote.detail.week52Low))
      ? Number(quote.detail.week52Low)
      : cboeQuote?.week52Low ?? null;
  const week52High =
    quote?.detail?.week52High && Number.isFinite(Number(quote.detail.week52High))
      ? Number(quote.detail.week52High)
      : cboeQuote?.week52High ?? null;

  const seeded = useMemo(
    () => defaultAssumptionsFromFundamentals(fa, livePrice, riskFree.rate, betaState.value),
    [fa, livePrice, riskFree.rate, betaState.value],
  );

  return {
    symbol: normalized,
    listing,
    fa,
    livePrice,
    week52Low,
    week52High,
    riskFreePct: riskFree.rate,
    riskFreeLive: riskFree.live,
    beta: betaState.value,
    betaComputed: betaState.computed,
    seeded,
    loading,
    error,
    reload: () => setTick((n) => n + 1),
  };
}

/** Applies optional command-line overrides (years, erp, tg, wacc) and optional saved model onto seeded assumptions. */
export function resolveActiveAssumptions(
  seeded: DcfAssumptions,
  savedModel: SavedDcfModel | undefined,
  options: Record<string, string>,
  livePrice: number | null,
): DcfAssumptions {
  const base: DcfAssumptions = savedModel
    ? { ...savedModel.assumptions, currentPrice: livePrice ?? savedModel.assumptions.currentPrice ?? null }
    : { ...seeded };

  const yearsOpt = options["years"];
  if (yearsOpt === "10") base.years = 10;
  else if (yearsOpt === "5") base.years = 5;

  const erpOpt = Number(options["erp"]);
  if (options["erp"] && Number.isFinite(erpOpt) && erpOpt >= 0 && erpOpt <= 20) base.erpPct = erpOpt;

  const tgOpt = Number(options["tg"]);
  if (options["tg"] && Number.isFinite(tgOpt) && tgOpt >= -5 && tgOpt <= 15) base.terminalGrowthPct = tgOpt;

  const waccOpt = Number(options["wacc"]);
  if (options["wacc"] && Number.isFinite(waccOpt) && waccOpt >= 0.5 && waccOpt <= 50) base.waccPct = waccOpt;

  return base;
}
