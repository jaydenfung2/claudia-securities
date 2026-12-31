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
import { effectiveBookedTrades, evaluatePortfolio, buildHistoricalPortfolioCurve, type PortfolioValuation } from "@shared/portfolio/valuation";
import { computeActualPerformanceRisk } from "@features/analytics/risk/riskMath";
import type { ActualPerformanceRisk } from "@features/analytics/risk/types";
import {
  computePnlDecomposition,
  fixedFxToGbp,
  gbpPerUnitFromPair,
  resolveBaselineBar,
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
  benchmarkSymbol: string;
  positions: Position[];
  trades: Trade[];
  quotes: QuotesResponse["quotes"];
  fxLive: QuotesResponse["fx"];
  histByListing: Record<string, { bars: Bar[]; source: string | null; stale: boolean }>;
  fxHistByCcy: Record<string, { pair: string; bars: Bar[]; stale: boolean }>;
  benchBars: Bar[];
  sectorsBySymbol: Record<string, string | null>;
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
  const chart = await fetchYahooChart(`${pair}=X`, { range: "1y" });
  if (chart && chart.bars.length > 0) return { pair, bars: chart.bars, stale: false };
  return { pair, bars: [], stale: false };
}

async function loadSnapshot(
  portfolioId: string,
  portfolioName: string,
  baseCurrency: string,
  benchmarkSymbol: string,
  force: boolean,
): Promise<RawPnlSnapshot> {
  if (!force && cachedSnap && cachedSnap.portfolioId === portfolioId && Date.now() - cachedSnap.at <= CACHE_TTL_MS) {
    return cachedSnap.value;
  }

  const [posRes, tradeRes] = await Promise.allSettled([
    api.get<Position[]>(`/api/portfolio/${encodeURIComponent(portfolioId)}/positions?all=1`),
    api.get<Trade[]>(`/api/portfolio/${encodeURIComponent(portfolioId)}/trades?limit=200`),
  ]);

  const positions = posRes.status === "fulfilled" ? posRes.value : [];
  const trades = tradeRes.status === "fulfilled" ? tradeRes.value : [];
  const openNonCash = positions.filter((p) => {
    const qty = Number(p.quantity);
    return Number.isFinite(qty) && qty !== 0 && p.exchange.trim().toUpperCase() !== "CASH";
  });

  const ids = openNonCash.map((p) => p.securityId).join(",");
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
      openNonCash
        .map((p) => p.currency.trim().toUpperCase())
        .filter((c) => fixedFxToGbp(c) === null),
    ),
  ];

  const [histSettled, fxSettled, sectorSettled, benchChart] = await Promise.allSettled([
    Promise.allSettled(
      openNonCash.map(async (p) => {
        const listingId = `${p.exchange.trim().toUpperCase()}:${p.symbol.trim().toUpperCase()}`;
        const res = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(listingId)}`);
        return { listingId, bars: res.bars, source: res.source, stale: res.stale };
      }),
    ),
    Promise.allSettled(
      uniqueCcys.map(async (ccy) => ({ ccy, ...(await fetchFxHistory(ccy)) })),
    ),
    Promise.allSettled(
      openNonCash.map(async (p) => {
        const ySym = yahooProfileSymbol(p.symbol, p.exchange);
        const prof = await fetchAssetProfile(ySym);
        return { symbol: p.symbol.trim().toUpperCase(), sector: prof?.sector ?? null };
      }),
    ),
    fetchYahooChart(benchmarkSymbol, { range: "2y" }),
  ]);

  const histByListing: RawPnlSnapshot["histByListing"] = {};
  let anyStale = false;
  if (histSettled.status === "fulfilled") {
    for (const r of histSettled.value) {
      if (r.status === "fulfilled") {
        histByListing[r.value.listingId] = { bars: r.value.bars, source: r.value.source, stale: r.value.stale };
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
  if (sectorSettled.status === "fulfilled") {
    for (const r of sectorSettled.value) {
      if (r.status === "fulfilled") {
        sectorsBySymbol[r.value.symbol] = r.value.sector;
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
    benchmarkSymbol,
    positions,
    trades,
    quotes,
    fxLive,
    histByListing,
    fxHistByCcy,
    benchBars: benchChart.status === "fulfilled" && benchChart.value ? benchChart.value.bars : [],
    sectorsBySymbol,
    updatedAt: new Date().toISOString(),
    anyStale,
  };
  cachedSnap = { at: Date.now(), portfolioId, value: snap };
  return snap;
}

export interface UsePnlDataResult {
  decomp: PnlDecompositionResult | null;
  valuation: PortfolioValuation | null;
  actualRisk: ActualPerformanceRisk | null;
  histByListing: Record<string, { bars: Bar[]; source: string | null; stale: boolean }>;
  benchmarkSymbol: string;
  portfolioName: string | null;
  loading: boolean;
  error: string | null;
  updatedAt: string | null;
  anyStale: boolean;
  anyTruncated: boolean;
  sectorsLoaded: number;
  sectorsTotal: number;
  reload: () => void;
}

export function usePnlData(windowKey: PnlWindow, tickerFilter: string | null): UsePnlDataResult {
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
    const benchSym = (p.benchmarkSymbol ?? "SPY").trim().toUpperCase();
    void loadSnapshot(p.portfolioId, p.name, p.baseCurrency, benchSym, tick > 0)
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
    for (const t of effectiveBookedTrades(snap.trades)) {
      if (t.exchange.trim().toUpperCase() === "CASH") continue;
      const list = tradesBySecId.get(t.securityId);
      if (list) list.push(t);
      else tradesBySecId.set(t.securityId, [t]);
    }

    let extraRealisedGbp = 0;
    const inputs: HoldingPnlInput[] = [];
    let anyTruncated = false;

    for (const p of snap.positions) {
      const ex = p.exchange.trim().toUpperCase();
      if (ex === "CASH") continue;
      const sym = p.symbol.trim().toUpperCase();
      if (filterUpper && sym !== filterUpper && `${ex}:${sym}` !== filterUpper) continue;

      const qty = Number(p.quantity);
      const vp = valBySecId.get(p.securityId);
      if (!Number.isFinite(qty) || qty === 0) {
        extraRealisedGbp += vp?.realisedPnlGbp ?? 0;
        continue;
      }

      const listingId = `${ex}:${sym}`;
      const ccy = p.currency.trim().toUpperCase();
      const q = snap.quotes[p.securityId];
      const hist = snap.histByListing[listingId];
      const base = hist ? resolveBaselineBar(hist.bars, windowKey, refDate) : { startBar: null, endBar: null, startDate: null, truncated: false };

      const livePx = q ? Number(q.price) : NaN;
      const prevClose = q?.previousClose ? Number(q.previousClose) : NaN;
      const avco = Number(p.avgCost);

      const p1 = Number.isFinite(livePx) && livePx > 0 ? livePx : base.endBar?.close ?? (Number.isFinite(avco) && avco > 0 ? avco : NaN);
      let rawP0: number;
      let truncated = false;
      if (windowKey === "1D") {
        rawP0 = Number.isFinite(prevClose) && prevClose > 0 ? prevClose : base.startBar?.close ?? p1;
      } else {
        rawP0 = base.startBar?.close ?? (Number.isFinite(prevClose) && prevClose > 0 ? prevClose : p1);
        truncated = base.truncated || !base.startBar;
      }
      if (!Number.isFinite(rawP0) || !Number.isFinite(p1) || rawP0 <= 0 || p1 <= 0) continue;

      const fixed = fixedFxToGbp(ccy);
      let rawFx0 = fixed ?? 1;
      let fx1 = fixed ?? 1;
      if (fixed === null) {
        const liveFxRate = snap.fxLive[ccy] ? Number(snap.fxLive[ccy]!.rate) : NaN;
        const fxHist = snap.fxHistByCcy[ccy];
        const fxBase = fxHist ? resolveBaselineBar(fxHist.bars, windowKey, refDate) : null;
        const histFx1 = fxBase?.endBar && fxHist ? gbpPerUnitFromPair(fxHist.pair, fxBase.endBar.close) : null;
        const histFx0 = fxBase?.startBar && fxHist ? gbpPerUnitFromPair(fxHist.pair, fxBase.startBar.close) : null;
        fx1 = Number.isFinite(liveFxRate) && liveFxRate > 0 ? liveFxRate : histFx1 ?? 1;
        rawFx0 = histFx0 ?? fx1;
      }

      const secTrades = tradesBySecId.get(p.securityId) ?? [];
      const windowStartIso = windowStartDate(windowKey, base.endBar?.date ?? refDate);
      const baselineDate =
        windowKey === "1D" ? (base.startBar?.date ?? windowStartIso) : (base.startBar?.date ?? null);
      const adj = resolveTradeAdjustedBaseline({
        trades: secTrades,
        currency: ccy,
        baseCurrency: snap.baseCurrency,
        baselineDate,
        windowStartIso,
        windowP0: rawP0,
        windowFx0: rawFx0,
        liveFx: snap.fxLive,
      });

      const p0 = adj.effectiveP0;
      const fx0 = adj.effectiveFx0;
      if (!Number.isFinite(p0) || p0 <= 0 || !Number.isFinite(fx0) || fx0 <= 0) continue;
      if (adj.addedSinceDate) truncated = false;
      if (truncated) anyTruncated = true;

      inputs.push({
        securityId: p.securityId,
        symbol: sym,
        exchange: ex,
        listingId,
        name: p.name,
        assetClass: p.assetClass,
        currency: ccy,
        quantity: qty,
        p0,
        p1,
        fx0ToGbp: fx0,
        fx1ToGbp: fx1,
        sector: snap.sectorsBySymbol[sym] ?? null,
        realisedGbp: vp?.realisedPnlGbp ?? 0,
        unrealisedAvcoGbp: vp?.unrealisedPnlGbp ?? undefined,
        priceSource: q?.source ?? hist?.source ?? null,
        stale: Boolean(q?.stale || hist?.stale),
        truncated,
        addedSinceDate: adj.addedSinceDate,
        extraLocalPnlGbp: adj.intraWindowLocalPnlGbp,
        extraFxPnlGbp: adj.intraWindowFxPnlGbp,
        extraCrossPnlGbp: adj.intraWindowCrossPnlGbp,
      });
    }

    const decomp = computePnlDecomposition(inputs, extraRealisedGbp);
    const sectorsLoaded = decomp.rows.filter((r) => Boolean(snap.sectorsBySymbol[r.symbol])).length;

    // Build actual realised NAV curve & Sharpe / Alpha against benchmark
    const booked = effectiveBookedTrades(snap.trades);
    let actualRisk: ActualPerformanceRisk | null = null;
    if (booked.length > 0) {
      const posBarsBySecId: Record<string, Bar[]> = {};
      for (const p of snap.positions) {
        if (p.exchange.toUpperCase() === "CASH") continue;
        const lid = `${p.exchange.trim().toUpperCase()}:${p.symbol.trim().toUpperCase()}`;
        const bars = snap.histByListing[lid]?.bars;
        if (bars && bars.length > 0) posBarsBySecId[p.securityId] = bars;
      }
      const dateSet = new Set<string>();
      for (const b of snap.benchBars) dateSet.add(b.date);
      for (const bars of Object.values(posBarsBySecId)) for (const b of bars) dateSet.add(b.date);
      const start = pf.portfolio?.inceptionDate ?? booked[0]?.tradeDate ?? null;
      const dates = [...dateSet].filter((d) => !start || d >= start).sort();
      const fxPlain: Record<string, Bar[]> = {};
      for (const [ccy, entry] of Object.entries(snap.fxHistByCcy)) fxPlain[ccy] = entry.bars;
      const curve = buildHistoricalPortfolioCurve({
        startingCapital: pf.portfolio?.startingCapital ?? "10000",
        baseCurrency: snap.baseCurrency,
        inceptionDate: start,
        trades: snap.trades,
        dates,
        posBarsBySecId,
        fxBarsByCcy: fxPlain,
        liveFx: snap.fxLive,
      });
      actualRisk = computeActualPerformanceRisk(
        curve,
        snap.benchBars.map((b) => ({ date: b.date, close: b.close })),
        snap.benchmarkSymbol,
      );
    }

    return {
      decomp,
      valuation: val,
      actualRisk,
      anyTruncated,
      sectorsLoaded,
      sectorsTotal: decomp.rows.length,
    };
  }, [snap, windowKey, tickerFilter, pf.portfolio?.startingCapital, pf.portfolio?.inceptionDate]);

  return {
    decomp: computed?.decomp ?? null,
    valuation: computed?.valuation ?? null,
    actualRisk: computed?.actualRisk ?? null,
    histByListing: snap?.histByListing ?? {},
    benchmarkSymbol: snap?.benchmarkSymbol ?? (pf.portfolio?.benchmarkSymbol ?? "SPY").trim().toUpperCase(),
    portfolioName: snap?.portfolioName ?? pf.portfolio?.name ?? null,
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
