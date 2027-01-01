import { useEffect, useMemo, useState } from "react";
import { api, useApi, usePortfolio, type Bar, type HistoryResponse, type Listing, type Position, type Trade } from "@shared/api";
import { fetchCboeQuote, fetchYahooChart, usePrices } from "@shared/market";
import { fetchAssetProfile, type YahooAssetProfile } from "@shared/market/yahooQuoteSummary";
import { buildHistoricalPortfolioCurve, effectiveBookedTrades, evaluatePortfolio, type HistoricalCurvePoint, type PortfolioValuation } from "@shared/portfolio/valuation";
import { computeFactorModel, MARKET_PROXIES, resolveSectorEtf, type MarketProxy } from "./factorMath";
import { computeActualPerformanceRisk, computePortfolioRisk, computePortfolioStructure, computeWindowedPerformanceMetrics } from "./riskMath";
import type { ActualPerformanceRisk, CurrentFactorSnapshot, DailyClosePoint, PortfolioStructureMetrics, RiskLimit, RiskPositionInput, WindowedPerfRow } from "./types";

const HISTORY_TTL_MS = 10 * 60_000;
const historyCache = new Map<string, { at: number; bars: Bar[] }>();
const resolveCache = new Map<string, { at: number; listingId: string | null }>();

async function fetchBars(listingId: string): Promise<Bar[]> {
  const hit = historyCache.get(listingId);
  if (hit && Date.now() - hit.at <= HISTORY_TTL_MS) return hit.bars;
  const res = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(listingId)}`);
  if (res.reason !== "budget") {
    historyCache.set(listingId, { at: Date.now(), bars: res.bars });
  }
  return res.bars;
}

async function resolveListingId(symbol: string): Promise<string | null> {
  const key = symbol.trim().toUpperCase();
  const hit = resolveCache.get(key);
  if (hit && Date.now() - hit.at <= HISTORY_TTL_MS) return hit.listingId;
  try {
    const listings = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(key)}`);
    const picked = listings.find((l) => l.active) ?? listings[0] ?? null;
    const listingId = picked?.listingId ?? null;
    resolveCache.set(key, { at: Date.now(), listingId });
    return listingId;
  } catch {
    resolveCache.set(key, { at: Date.now(), listingId: null });
    return null;
  }
}

async function fetchYahooDailySeries(symbol: string, range: string): Promise<DailyClosePoint[]> {
  const chart = await fetchYahooChart(symbol, { range, ttlMs: HISTORY_TTL_MS, cacheEmpty: true });
  return chart?.points ?? [];
}

function yahooRangeForDays(lookbackDays: number): string {
  if (lookbackDays > 260) return "5y";
  if (lookbackDays > 130) return "2y";
  return "1y";
}

/**
 * Loads daily close history for a factor ETF or macro symbol:
 * tries `/api/listings/resolve/:sym` -> `/api/market/history/:listingId` first,
 * falling back to Yahoo Finance chart history via the platform bridge (e.g. `^TNX`, `DX-Y.NYB`).
 */
export async function fetchFactorSymbolHistory(
  symbol: string,
  lookbackDays = 252,
): Promise<DailyClosePoint[]> {
  const clean = symbol.trim().toUpperCase();
  if (!clean) return [];
  const skipResolve = clean.startsWith("^") || clean.includes("=");
  if (!skipResolve) {
    const listingId = await resolveListingId(clean);
    if (listingId) {
      try {
        const bars = await fetchBars(listingId);
        if (bars.length >= 15) {
          return bars.map((b) => ({ date: b.date, close: b.close }));
        }
      } catch {
        // Fall through to Yahoo fallback.
      }
    }
  }
  return fetchYahooDailySeries(clean, yahooRangeForDays(lookbackDays));
}

export interface FactorSeriesState {
  series: Record<string, DailyClosePoint[]>;
  loading: boolean;
}

/** Loads and caches daily close series for a dynamic list of factor ETF / macro symbols. */
export function useFactorSeries(symbols: readonly string[], lookbackDays = 252): FactorSeriesState {
  const key = useMemo(
    () => [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))].sort().join("|"),
    [symbols],
  );
  const [series, setSeries] = useState<Record<string, DailyClosePoint[]>>({});
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!key) {
      setSeries({});
      setLoading(false);
      return;
    }
    const list = key.split("|");
    let cancelled = false;
    setLoading(true);
    void Promise.all(
      list.map(async (sym) => {
        const pts = await fetchFactorSymbolHistory(sym, lookbackDays).catch(() => [] as DailyClosePoint[]);
        return [sym, pts] as const;
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, DailyClosePoint[]> = {};
      for (const [sym, pts] of entries) {
        if (pts.length > 0) next[sym] = pts;
      }
      setSeries(next);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [key, lookbackDays]);

  return { series, loading };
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
  report: {
    fund: string;
    pending: boolean;
    error: string | null;
    incompletePrices: boolean;
    pricesAt: string | null;
  };
  positions: RiskPositionInput[];
  trades: Trade[];
  valuation: PortfolioValuation;
  benchmarkSymbol: string;
  actualCurve: HistoricalCurvePoint[];
  actualRisk: ActualPerformanceRisk;
  windowedPerf: WindowedPerfRow[];
  factorSnapshot: CurrentFactorSnapshot | null;
  structure: PortfolioStructureMetrics;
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

  const missingQuoteKey = useMemo(() => {
    if (!prices.loaded) return "";
    return activePositions
      .filter((p) => {
        const q = prices.quotes[p.securityId];
        const px = q ? Number(q.price) : NaN;
        return !Number.isFinite(px) || px <= 0;
      })
      .map((p) => `${p.exchange.toUpperCase()}:${p.symbol.toUpperCase()}`)
      .sort()
      .join("|");
  }, [activePositions, prices.loaded, prices.quotes]);

  const [cboeQuotes, setCboeQuotes] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!missingQuoteKey) {
      setCboeQuotes({});
      return;
    }
    const entries = [...new Set(missingQuoteKey.split("|").filter(Boolean))];
    let cancelled = false;
    void Promise.all(
      entries.map(async (listingId) => {
        const sym = listingId.split(":").at(-1) ?? listingId;
        const cq = await fetchCboeQuote(listingId).catch(() => null);
        return [sym, cq && cq.price > 0 ? cq.price : null] as const;
      }),
    ).then((pairs) => {
      if (cancelled) return;
      const next: Record<string, number> = {};
      for (const [sym, px] of pairs) {
        if (px !== null) next[sym] = px;
      }
      setCboeQuotes(next);
    });
    return () => {
      cancelled = true;
    };
  }, [missingQuoteKey]);

  const symbolKey = useMemo(
    () =>
      [...new Set(activePositions.map((p) => p.symbol.toUpperCase()).filter(Boolean))]
        .sort()
        .join("|"),
    [activePositions],
  );

  const [profilesBySymbol, setProfilesBySymbol] = useState<Record<string, YahooAssetProfile>>({});

  useEffect(() => {
    if (!symbolKey) {
      setProfilesBySymbol({});
      return;
    }
    const symbols = symbolKey.split("|");
    let cancelled = false;
    void Promise.all(
      symbols.map(async (sym) => {
        const profile = await fetchAssetProfile(sym).catch(() => null);
        return [sym, profile] as const;
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, YahooAssetProfile> = {};
      for (const [sym, profile] of entries) {
        if (profile) next[sym] = profile;
      }
      setProfilesBySymbol(next);
    });
    return () => {
      cancelled = true;
    };
  }, [symbolKey]);

  const { positions, unpricedCount, navGbp, valuation } = useMemo(() => {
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

      const profile = profilesBySymbol[sym];

      out.push({
        symbol: sym,
        name: p.name,
        exchange: p.exchange,
        assetClass: p.assetClass,
        sector: profile?.sector ?? null,
        industry: profile?.industry ?? null,
        country: profile?.country ?? null,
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
      valuation: val,
    };
  }, [activePositions, prices.quotes, prices.fx, cboeQuotes, profilesBySymbol, port.portfolio?.startingCapital, port.portfolio?.baseCurrency, trRes.data]);

  const trades = useMemo(() => trRes.data ?? [], [trRes.data]);
  const benchmarkSymbol = (port.portfolio?.benchmarkSymbol ?? "SPY").trim().toUpperCase();

  // Track all traded securities (open & closed) and FX pairs for actual NAV curve reconstruction.
  const bookedTrades = useMemo(() => effectiveBookedTrades(trades), [trades]);
  const extraHistoryKey = useMemo(() => {
    const openSet = new Set(activePositions.map((p) => p.securityId));
    const closedSecs = new Set<string>();
    const ccys = new Set<string>();
    for (const t of bookedTrades) {
      if (t.exchange.toUpperCase() === "CASH") {
        const c = t.symbol.toUpperCase();
        if (c !== "GBP" && c !== "GBX") ccys.add(c);
        continue;
      }
      if (!openSet.has(t.securityId)) {
        closedSecs.add(`${t.securityId}=${t.exchange}:${t.symbol}`);
      }
      const c = t.currency.toUpperCase();
      if (c !== "GBP" && c !== "GBX") ccys.add(c);
    }
    return `${[...closedSecs].sort().join(",")}|${[...ccys].sort().join(",")}`;
  }, [activePositions, bookedTrades]);

  const factorSymsNeeded = useMemo(() => {
    if (positions.length === 0 && bookedTrades.length === 0) return [];
    const set = new Set<string>([benchmarkSymbol, "TLT"]);
    const proxy = (MARKET_PROXIES as readonly string[]).includes(benchmarkSymbol) ? benchmarkSymbol : "SPY";
    set.add(proxy);
    for (const p of positions) set.add(resolveSectorEtf(p.sector, p.industry));
    return [...set].sort();
  }, [benchmarkSymbol, positions, bookedTrades.length]);

  const { series: factorSeries } = useFactorSeries(factorSymsNeeded, lookbackDays);
  const [closedBarsBySecId, setClosedBarsBySecId] = useState<Record<string, Bar[]>>({});
  const [fxBarsByCcy, setFxBarsByCcy] = useState<Record<string, Bar[]>>({});

  useEffect(() => {
    const [closedRaw = "", ccyRaw = ""] = extraHistoryKey.split("|");
    const closedList = closedRaw ? closedRaw.split(",").filter(Boolean) : [];
    const ccyList = ccyRaw ? ccyRaw.split(",").filter(Boolean) : [];
    if (closedList.length === 0 && ccyList.length === 0) {
      setClosedBarsBySecId({});
      setFxBarsByCcy({});
      return;
    }
    let cancelled = false;
    void Promise.all([
      Promise.all(
        closedList.map(async (entry) => {
          const idx = entry.indexOf("=");
          const secId = entry.slice(0, idx);
          const lid = entry.slice(idx + 1);
          try {
            return [secId, await fetchBars(lid)] as const;
          } catch {
            return [secId, [] as Bar[]] as const;
          }
        }),
      ),
      Promise.all(
        ccyList.map(async (ccy) => {
          try {
            const bars = await fetchBars(`FX:${ccy}GBP`);
            if (bars.length > 0) return [ccy, bars] as const;
          } catch {
            // Fall through to Yahoo direct FX pair
          }
          const chart = await fetchYahooChart(`${ccy}GBP=X`, { range: yahooRangeForDays(lookbackDays), ttlMs: HISTORY_TTL_MS, cacheEmpty: true });
          return [ccy, chart?.bars ?? []] as const;
        }),
      ),
    ]).then(([cEntries, fEntries]) => {
      if (cancelled) return;
      const cMap: Record<string, Bar[]> = {};
      for (const [k, v] of cEntries) cMap[k] = [...v];
      const fMap: Record<string, Bar[]> = {};
      for (const [k, v] of fEntries) fMap[k] = [...v];
      setClosedBarsBySecId(cMap);
      setFxBarsByCcy(fMap);
    });
    return () => {
      cancelled = true;
    };
  }, [extraHistoryKey, lookbackDays]);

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

  const { actualCurve, actualRisk, windowedPerf } = useMemo(() => {
    const benchPts = factorSeries[benchmarkSymbol] ?? [];
    if (bookedTrades.length === 0) {
      return {
        actualCurve: [] as HistoricalCurvePoint[],
        actualRisk: computeActualPerformanceRisk([], benchPts, benchmarkSymbol),
        windowedPerf: computeWindowedPerformanceMetrics([], benchPts, benchmarkSymbol),
      };
    }
    const posBarsBySecId: Record<string, Bar[]> = { ...closedBarsBySecId };
    for (const p of activePositions) {
      const sym = p.symbol.toUpperCase();
      if (barsBySymbol[sym] && barsBySymbol[sym]!.length > 0) {
        posBarsBySecId[p.securityId] = barsBySymbol[sym]!;
      }
    }
    const dateSet = new Set<string>();
    for (const pt of benchPts) dateSet.add(pt.date);
    for (const bars of Object.values(posBarsBySecId)) {
      for (const b of bars) dateSet.add(b.date);
    }
    const start = port.portfolio?.inceptionDate ?? bookedTrades[0]?.tradeDate ?? null;
    const dates = [...dateSet].filter((d) => !start || d >= start).sort();
    const curve = buildHistoricalPortfolioCurve({
      startingCapital: port.portfolio?.startingCapital ?? "10000",
      baseCurrency: port.portfolio?.baseCurrency ?? "GBP",
      inceptionDate: start,
      trades,
      dates,
      posBarsBySecId,
      fxBarsByCcy,
      liveFx: prices.fx,
    });
    const risk = computeActualPerformanceRisk(curve, benchPts, benchmarkSymbol);
    const windowed = computeWindowedPerformanceMetrics(curve, benchPts, benchmarkSymbol);
    return { actualCurve: curve, actualRisk: risk, windowedPerf: windowed };
  }, [bookedTrades, trades, activePositions, barsBySymbol, closedBarsBySecId, fxBarsByCcy, factorSeries, benchmarkSymbol, port.portfolio?.inceptionDate, port.portfolio?.startingCapital, port.portfolio?.baseCurrency, prices.fx]);

  const factorSnapshot = useMemo<CurrentFactorSnapshot | null>(() => {
    if (positions.length === 0) return null;
    const proxy: MarketProxy = (MARKET_PROXIES as readonly string[]).includes(benchmarkSymbol)
      ? (benchmarkSymbol as MarketProxy)
      : "SPY";
    const model = computeFactorModel({
      positions,
      positionSeries: returnSeries,
      factorSeries,
      navGbp,
      marketProxy: proxy,
      enabledMacros: ["rates"],
      lookbackDays,
    });
    if (!model.portfolio) return null;
    const mktIdx = model.factors.findIndex((f) => f.key === "market");
    const ratesIdx = model.factors.findIndex((f) => f.key === "rates");
    const etfMap = new Map<string, { etf: string; sector: string; beta: number }>();
    for (const h of model.holdings) {
      const indBeta = h.betaByKey["industry"];
      if (indBeta === null || indBeta === undefined || !Number.isFinite(indBeta)) continue;
      const contrib = (h.weightPct / 100) * indBeta;
      const sector = h.sector || "Unclassified";
      const existing = etfMap.get(h.sectorEtf);
      if (existing) existing.beta += contrib;
      else etfMap.set(h.sectorEtf, { etf: h.sectorEtf, sector, beta: contrib });
    }
    return {
      marketProxy: model.marketProxy,
      marketBeta: mktIdx >= 0 ? (model.portfolio.betas[mktIdx] ?? 0) : 0,
      ratesBeta: ratesIdx >= 0 ? (model.portfolio.betas[ratesIdx] ?? null) : null,
      industryBetas: [...etfMap.values()].sort((a, b) => Math.abs(b.beta) - Math.abs(a.beta)),
      r2: model.portfolio.r2,
      systematicPct: model.portfolio.decomp.factorTotalVarPct,
      idioPct: model.portfolio.decomp.idioVarPct,
      factorAlphaAnnPct: model.portfolio.alphaAnnPct,
      observations: model.observations,
    };
  }, [positions, returnSeries, factorSeries, navGbp, benchmarkSymbol, lookbackDays]);

  const structure = useMemo<PortfolioStructureMetrics>(() => {
    const summary = computePortfolioRisk(positions, returnSeries, 95, navGbp);
    return computePortfolioStructure(positions, navGbp, valuation.freeCashGbp, valuation.foreignCashGbp, summary);
  }, [positions, returnSeries, navGbp, valuation.freeCashGbp, valuation.foreignCashGbp]);

  const error = port.error?.message ?? posRes.error?.message ?? null;
  const loading = port.loading || (posRes.loading && !posRes.data);

  return {
    report: {
      fund: port.portfolio?.name ?? "",
      pending: !posRes.data || trRes.loading || limitsRes.loading,
      error: error ?? trRes.error?.message ?? limitsRes.error?.message ?? null,
      incompletePrices: Boolean(prices.error || missingQuoteKey) || activePositions.some((p) =>
        p.currency !== "GBP" && p.currency !== "GBX" && !(Number(prices.fx[p.currency]?.rate) > 0)),
      pricesAt: prices.fetchedAt,
    },
    positions,
    trades,
    valuation,
    benchmarkSymbol,
    actualCurve,
    actualRisk,
    windowedPerf,
    factorSnapshot,
    structure,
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
