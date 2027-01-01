import { useCallback, useEffect, useMemo, useState } from "react";
import {
  api,
  usePortfolio,
  type Bar,
  type HistoryResponse,
  type Position,
  type QuotesResponse,
  type Trade,
} from "@shared/api";
import { todayUk } from "@shared/format";
import { fetchAssetProfile, fetchYahooChart, toYahooSymbol } from "@shared/market";
import { effectiveBookedTrades, evaluatePortfolio, type PortfolioValuation } from "@shared/portfolio/valuation";
import {
  computePnlDecomposition,
  fixedFxToGbp,
  gbpPerUnitFromPair,
  resolveBaselineBar,
  resolveCustomDateRange,
  resolveTradeAdjustedBaseline,
  windowStartDate,
  type HoldingPnlInput,
  type PnlDecompositionResult,
  type PnlWindow,
} from "./pnlMath";

interface RawPnlSnapshot {
  portfolioId: string;
  portfolioName: string;
  baseCurrency: string;
  positions: Position[];
  trades: Trade[];
  quotes: QuotesResponse["quotes"];
  fxLive: QuotesResponse["fx"];
  histByListing: Record<string, { bars: Bar[]; source: string | null; stale: boolean }>;
  posBarsBySecId: Record<string, Bar[]>;
  fxHistByCcy: Record<string, { pair: string; bars: Bar[]; stale: boolean }>;
  sectorsBySymbol: Record<string, string | null>;
  industriesBySymbol: Record<string, string | null>;
  updatedAt: string;
  anyStale: boolean;
}

const CACHE_TTL_MS = 2 * 60_000;
let cachedSnap: { at: number; portfolioId: string; value: RawPnlSnapshot } | null = null;

function yahooProfileSymbol(symbol: string, exchange: string): string {
  return toYahooSymbol(symbol, exchange);
}

async function fetchFxHistory(ccy: string): Promise<{ pair: string; bars: Bar[]; stale: boolean }> {
  const pair = `GBP${ccy}`;
  try {
    const res = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(`FX:${pair}`)}`);
    if (res.bars.length > 0) return { pair, bars: res.bars, stale: res.stale };
  } catch {
    // Fallback to Yahoo via shared cached helper.
  }
  const chart = await fetchYahooChart(`${pair}=X`, { range: "5y" });
  if (chart && chart.bars.length > 0) return { pair, bars: chart.bars, stale: false };
  return { pair, bars: [], stale: false };
}

async function loadSnapshot(
  portfolioId: string,
  portfolioName: string,
  baseCurrency: string,
  force: boolean,
): Promise<RawPnlSnapshot> {
  if (!force && cachedSnap && cachedSnap.portfolioId === portfolioId && Date.now() - cachedSnap.at <= CACHE_TTL_MS) {
    return cachedSnap.value;
  }

  const [posRes, tradeRes] = await Promise.allSettled([
    api.get<Position[]>(`/api/portfolio/${encodeURIComponent(portfolioId)}/positions?all=1`),
    api.get<Trade[]>(`/api/portfolio/${encodeURIComponent(portfolioId)}/trades?limit=500`),
  ]);

  const positions = posRes.status === "fulfilled" ? posRes.value : [];
  const trades = tradeRes.status === "fulfilled" ? tradeRes.value : [];
  const openNonCash = positions.filter((p) => {
    const qty = Number(p.quantity);
    return Number.isFinite(qty) && qty !== 0 && p.exchange.trim().toUpperCase() !== "CASH";
  });

  // Load history and sectors for ALL traded non-cash securities (open AND closed) for accurate day-by-day attribution.
  const allTradedMap = new Map<string, { securityId: string; exchange: string; symbol: string; currency: string }>();
  for (const p of openNonCash) {
    allTradedMap.set(p.securityId, {
      securityId: p.securityId,
      exchange: p.exchange.trim().toUpperCase(),
      symbol: p.symbol.trim().toUpperCase(),
      currency: p.currency.trim().toUpperCase(),
    });
  }
  for (const t of effectiveBookedTrades(trades)) {
    const ex = t.exchange.trim().toUpperCase();
    if (ex === "CASH" || allTradedMap.has(t.securityId)) continue;
    allTradedMap.set(t.securityId, {
      securityId: t.securityId,
      exchange: ex,
      symbol: t.symbol.trim().toUpperCase(),
      currency: t.currency.trim().toUpperCase(),
    });
  }
  const allTradedSecs = [...allTradedMap.values()];

  const ids = allTradedSecs.map((p) => p.securityId).join(",");
  let quotes: QuotesResponse["quotes"] = {};
  let fxLive: QuotesResponse["fx"] = {};
  if (ids) {
    try {
      const qr = await api.get<QuotesResponse>(`/api/market/quotes?ids=${encodeURIComponent(ids)}&base=GBP`);
      quotes = qr.quotes ?? {};
      fxLive = qr.fx ?? {};
    } catch {
      quotes = {};
      fxLive = {};
    }
  }

  const uniqueCcys = [
    ...new Set(
      allTradedSecs
        .map((p) => p.currency)
        .filter((c) => fixedFxToGbp(c) === null),
    ),
  ];

  const [histSettled, fxSettled, sectorSettled] = await Promise.allSettled([
    Promise.allSettled(
      allTradedSecs.map(async (p) => {
        const listingId = `${p.exchange}:${p.symbol}`;
        const res = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(listingId)}`);
        return { securityId: p.securityId, listingId, bars: res.bars, source: res.source, stale: res.stale };
      }),
    ),
    Promise.allSettled(
      uniqueCcys.map(async (ccy) => ({ ccy, ...(await fetchFxHistory(ccy)) })),
    ),
    Promise.allSettled(
      allTradedSecs.map(async (p) => {
        const ySym = yahooProfileSymbol(p.symbol, p.exchange);
        const prof = await fetchAssetProfile(ySym);
        return { symbol: p.symbol, sector: prof?.sector ?? null, industry: prof?.industry ?? null };
      }),
    ),
  ]);

  const histByListing: RawPnlSnapshot["histByListing"] = {};
  const posBarsBySecId: RawPnlSnapshot["posBarsBySecId"] = {};
  let anyStale = false;
  if (histSettled.status === "fulfilled") {
    for (const r of histSettled.value) {
      if (r.status === "fulfilled") {
        histByListing[r.value.listingId] = { bars: r.value.bars, source: r.value.source, stale: r.value.stale };
        posBarsBySecId[r.value.securityId] = r.value.bars;
        if (r.value.stale) anyStale = true;
      }
    }
  }

  const fxHistByCcy: RawPnlSnapshot["fxHistByCcy"] = {};
  if (fxSettled.status === "fulfilled") {
    for (const r of fxSettled.value) {
      if (r.status === "fulfilled") {
        fxHistByCcy[r.value.ccy] = { pair: r.value.pair, bars: r.value.bars, stale: r.value.stale };
        if (r.value.stale) anyStale = true;
      }
    }
  }

  const sectorsBySymbol: Record<string, string | null> = {};
  const industriesBySymbol: Record<string, string | null> = {};
  if (sectorSettled.status === "fulfilled") {
    for (const r of sectorSettled.value) {
      if (r.status === "fulfilled") {
        sectorsBySymbol[r.value.symbol] = r.value.sector;
        industriesBySymbol[r.value.symbol] = r.value.industry;
      }
    }
  }

  for (const q of Object.values(quotes)) {
    if (q.stale) anyStale = true;
  }

  const snap: RawPnlSnapshot = {
    portfolioId,
    portfolioName,
    baseCurrency,
    positions,
    trades,
    quotes,
    fxLive,
    histByListing,
    posBarsBySecId,
    fxHistByCcy,
    sectorsBySymbol,
    industriesBySymbol,
    updatedAt: new Date().toISOString(),
    anyStale,
  };
  cachedSnap = { at: Date.now(), portfolioId, value: snap };
  return snap;
}

export interface UsePnlDataResult {
  decomp: PnlDecompositionResult | null;
  valuation: PortfolioValuation | null;
  trades: Trade[];
  quotes: QuotesResponse["quotes"];
  fxLive: QuotesResponse["fx"];
  posBarsBySecId: Record<string, Bar[]>;
  fxHistByCcy: Record<string, { pair: string; bars: Bar[]; stale: boolean }>;
  sectorsBySymbol: Record<string, string | null>;
  industriesBySymbol: Record<string, string | null>;
  portfolioName: string | null;
  startingCapital: string;
  baseCurrency: string;
  inceptionDate: string | null;
  fromDate: string | null;
  toDate: string | null;
  loading: boolean;
  error: string | null;
  updatedAt: string | null;
  anyStale: boolean;
  anyTruncated: boolean;
  sectorsLoaded: number;
  sectorsTotal: number;
  reload: () => void;
}

export function usePnlData(
  windowKey: PnlWindow,
  tickerFilter: string | null,
  customFrom?: string | null,
  customTo?: string | null,
): UsePnlDataResult {
  const pf = usePortfolio();
  const [snap, setSnap] = useState<RawPnlSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const reload = useCallback(() => {
    cachedSnap = null;
    setTick((n) => n + 1);
  }, []);

  useEffect(() => {
    if (pf.loading) return;
    if (pf.error || !pf.portfolio) {
      setLoading(false);
      setError(pf.error?.message ?? "No portfolio configured.");
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    const p = pf.portfolio;
    void loadSnapshot(p.portfolioId, p.name, p.baseCurrency, tick > 0)
      .then((next) => {
        if (cancelled) return;
        setSnap(next);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Failed to load P&L data.");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [pf.loading, pf.error, pf.portfolio, tick]);

  const computed = useMemo(() => {
    if (!snap) return null;
    const refDate = todayUk();
    const filterUpper = tickerFilter ? tickerFilter.trim().toUpperCase() : null;
    const booked = effectiveBookedTrades(snap.trades);

    let earliestTradeDate: string | null = null;
    for (const t of booked) {
      const ex = t.exchange.trim().toUpperCase();
      if (ex === "CASH") continue;
      const sym = t.symbol.trim().toUpperCase();
      if (filterUpper && sym !== filterUpper && `${ex}:${sym}` !== filterUpper) continue;
      if (!earliestTradeDate || t.tradeDate < earliestTradeDate) {
        earliestTradeDate = t.tradeDate;
      }
    }
    const inceptionDate = earliestTradeDate ?? pf.portfolio?.inceptionDate ?? null;

    const customRange =
      windowKey === "CUSTOM" ? resolveCustomDateRange(refDate, customFrom, customTo) : null;
    const effectiveToDate = customRange ? customRange.toDate : refDate;
    const effectiveFromDate = customRange
      ? customRange.fromDate
      : windowKey === "SI"
        ? (inceptionDate ?? refDate)
        : windowStartDate(windowKey, refDate, inceptionDate);
    const isLiveEnd = windowKey !== "CUSTOM" || effectiveToDate >= refDate;

    // Use canonical AVCO evaluation for accurate realised/unrealised GBP figures.
    const val = evaluatePortfolio({
      startingCapital: pf.portfolio?.startingCapital ?? "10000",
      baseCurrency: snap.baseCurrency,
      trades: snap.trades,
      quotes: snap.quotes,
      fx: snap.fxLive,
    });
    const valBySecId = new Map<string, (typeof val.openPositions)[number]>();
    for (const vp of [...val.openPositions, ...val.closedPositions]) {
      valBySecId.set(vp.securityId, vp);
    }

    const tradesBySecId = new Map<string, Trade[]>();
    for (const t of booked) {
      if (t.exchange.trim().toUpperCase() === "CASH") continue;
      const list = tradesBySecId.get(t.securityId);
      if (list) list.push(t);
      else tradesBySecId.set(t.securityId, [t]);
    }

    // Build full non-cash security universe from BOTH positions and booked trades so closed holdings are included.
    const secUniverse = new Map<
      string,
      { securityId: string; symbol: string; exchange: string; name: string; assetClass: string; currency: string; avgCost: string }
    >();
    for (const p of snap.positions) {
      const ex = p.exchange.trim().toUpperCase();
      if (ex === "CASH") continue;
      secUniverse.set(p.securityId, {
        securityId: p.securityId,
        symbol: p.symbol.trim().toUpperCase(),
        exchange: ex,
        name: p.name,
        assetClass: p.assetClass,
        currency: p.currency.trim().toUpperCase(),
        avgCost: p.avgCost,
      });
    }
    for (const t of booked) {
      const ex = t.exchange.trim().toUpperCase();
      if (ex === "CASH" || secUniverse.has(t.securityId)) continue;
      secUniverse.set(t.securityId, {
        securityId: t.securityId,
        symbol: t.symbol.trim().toUpperCase(),
        exchange: ex,
        name: t.name,
        assetClass: "Equity",
        currency: t.currency.trim().toUpperCase(),
        avgCost: t.price,
      });
    }

    let extraRealisedGbp = 0;
    const inputs: HoldingPnlInput[] = [];
    let anyTruncated = false;

    for (const sec of secUniverse.values()) {
      const sym = sec.symbol;
      const ex = sec.exchange;
      if (filterUpper && sym !== filterUpper && `${ex}:${sym}` !== filterUpper) continue;

      const vp = valBySecId.get(sec.securityId);
      const listingId = `${ex}:${sym}`;
      const ccy = sec.currency;
      const q = snap.quotes[sec.securityId];
      const hist = snap.histByListing[listingId];
      const base = hist
        ? resolveBaselineBar(hist.bars, windowKey, effectiveToDate, customRange?.fromDate, customRange?.toDate)
        : { startBar: null, endBar: null, startDate: null, truncated: false };

      const livePx = isLiveEnd && q ? Number(q.price) : NaN;
      const prevClose = isLiveEnd && q?.previousClose ? Number(q.previousClose) : NaN;
      const avco = Number(sec.avgCost);
      const secTrades = tradesBySecId.get(sec.securityId) ?? [];
      const fallbackTradePx = secTrades.length > 0 ? Number(secTrades[secTrades.length - 1]!.price) : NaN;

      const p1 =
        Number.isFinite(livePx) && livePx > 0
          ? livePx
          : (base.endBar?.close ?? (Number.isFinite(avco) && avco > 0 ? avco : fallbackTradePx));

      let rawP0: number;
      let truncated = false;
      if (windowKey === "1D") {
        rawP0 = Number.isFinite(prevClose) && prevClose > 0 ? prevClose : base.startBar?.close ?? p1;
      } else if (windowKey === "SI") {
        rawP0 =
          base.startBar?.close ??
          (secTrades.length > 0 && Number.isFinite(avco) && avco > 0 ? avco : Number.isFinite(p1) && p1 > 0 ? p1 : NaN);
        truncated = false;
      } else {
        rawP0 = base.startBar?.close ?? (Number.isFinite(prevClose) && prevClose > 0 ? prevClose : p1);
        truncated = base.truncated || !base.startBar;
      }
      if (!Number.isFinite(rawP0) || !Number.isFinite(p1) || rawP0 <= 0 || p1 <= 0) {
        if (vp && Math.abs(vp.quantity) <= 1e-12) extraRealisedGbp += vp.realisedPnlGbp;
        continue;
      }

      const fixed = fixedFxToGbp(ccy);
      let rawFx0 = fixed ?? 1;
      let fx1 = fixed ?? 1;
      if (fixed === null) {
        const liveFxRate = isLiveEnd && snap.fxLive[ccy] ? Number(snap.fxLive[ccy]!.rate) : NaN;
        const fxHist = snap.fxHistByCcy[ccy];
        const fxBase = fxHist
          ? resolveBaselineBar(fxHist.bars, windowKey, effectiveToDate, customRange?.fromDate, customRange?.toDate)
          : null;
        const histFx1 = fxBase?.endBar && fxHist ? gbpPerUnitFromPair(fxHist.pair, fxBase.endBar.close) : null;
        const histFx0 = fxBase?.startBar && fxHist ? gbpPerUnitFromPair(fxHist.pair, fxBase.startBar.close) : null;
        fx1 = Number.isFinite(liveFxRate) && liveFxRate > 0 ? liveFxRate : (histFx1 ?? 1);
        rawFx0 = histFx0 ?? fx1;
      }

      const windowStartIso =
        windowKey === "SI"
          ? "1900-01-01"
          : windowKey === "CUSTOM"
            ? effectiveFromDate
            : windowStartDate(windowKey, base.endBar?.date ?? effectiveToDate, inceptionDate);
      const baselineDate =
        windowKey === "SI"
          ? null
          : windowKey === "1D"
            ? (base.startBar?.date ?? windowStartIso)
            : windowKey === "CUSTOM"
              ? (base.startBar && base.startBar.date < effectiveFromDate ? base.startBar.date : null)
              : (base.startBar?.date ?? null);

      const adj = resolveTradeAdjustedBaseline({
        trades: secTrades,
        currency: ccy,
        baseCurrency: snap.baseCurrency,
        baselineDate,
        windowStartIso,
        windowEndIso: effectiveToDate,
        windowP0: rawP0,
        windowFx0: rawFx0,
        liveFx: isLiveEnd ? snap.fxLive : undefined,
      });

      if (!adj.wasHeldInWindow) {
        extraRealisedGbp += vp?.realisedPnlGbp ?? 0;
        continue;
      }

      const p0 = adj.effectiveP0;
      const fx0 = adj.effectiveFx0;
      if (!Number.isFinite(p0) || p0 <= 0 || !Number.isFinite(fx0) || fx0 <= 0) continue;
      if (windowKey === "SI" || adj.addedSinceDate || adj.closedInWindow) truncated = false;
      if (truncated) anyTruncated = true;

      inputs.push({
        securityId: sec.securityId,
        symbol: sym,
        exchange: ex,
        listingId,
        name: sec.name,
        assetClass: sec.assetClass,
        currency: ccy,
        quantity: adj.closingQty,
        p0,
        p1,
        fx0ToGbp: fx0,
        fx1ToGbp: fx1,
        sector: snap.sectorsBySymbol[sym] ?? null,
        realisedGbp: vp?.realisedPnlGbp ?? 0,
        unrealisedAvcoGbp: adj.closedInWindow ? 0 : (vp?.unrealisedPnlGbp ?? undefined),
        priceSource: isLiveEnd ? (q?.source ?? hist?.source ?? null) : (hist?.source ?? null),
        stale: isLiveEnd ? Boolean(q?.stale || hist?.stale) : Boolean(hist?.stale),
        truncated,
        addedSinceDate: adj.addedSinceDate,
        closed: adj.closedInWindow,
        closedDate: adj.closedDate,
        heldSide: adj.heldSide,
        closedCostBasisGbp: adj.closedCostBasisGbp,
        extraLocalPnlGbp: adj.intraWindowLocalPnlGbp,
        extraFxPnlGbp: adj.intraWindowFxPnlGbp,
        extraCrossPnlGbp: adj.intraWindowCrossPnlGbp,
      });
    }

    const decomp = computePnlDecomposition(inputs, extraRealisedGbp);
    const sectorsLoaded = decomp.rows.filter((r) => Boolean(snap.sectorsBySymbol[r.symbol])).length;
    return {
      decomp,
      valuation: val,
      inceptionDate,
      fromDate: effectiveFromDate,
      toDate: effectiveToDate,
      anyTruncated,
      sectorsLoaded,
      sectorsTotal: decomp.rows.length,
    };
  }, [snap, windowKey, tickerFilter, customFrom, customTo, pf.portfolio?.startingCapital, pf.portfolio?.inceptionDate]);

  return {
    decomp: computed?.decomp ?? null,
    valuation: computed?.valuation ?? null,
    trades: snap?.trades ?? [],
    quotes: snap?.quotes ?? {},
    fxLive: snap?.fxLive ?? {},
    posBarsBySecId: snap?.posBarsBySecId ?? {},
    fxHistByCcy: snap?.fxHistByCcy ?? {},
    sectorsBySymbol: snap?.sectorsBySymbol ?? {},
    industriesBySymbol: snap?.industriesBySymbol ?? {},
    portfolioName: snap?.portfolioName ?? pf.portfolio?.name ?? null,
    startingCapital: pf.portfolio?.startingCapital ?? "10000",
    baseCurrency: snap?.baseCurrency ?? pf.portfolio?.baseCurrency ?? "GBP",
    inceptionDate: computed?.inceptionDate ?? pf.portfolio?.inceptionDate ?? null,
    fromDate: computed?.fromDate ?? null,
    toDate: computed?.toDate ?? null,
    loading: pf.loading || (loading && !snap),
    error,
    updatedAt: snap?.updatedAt ?? null,
    anyStale: snap?.anyStale ?? false,
    anyTruncated: computed?.anyTruncated ?? false,
    sectorsLoaded: computed?.sectorsLoaded ?? 0,
    sectorsTotal: computed?.sectorsTotal ?? 0,
    reload,
  };
}
