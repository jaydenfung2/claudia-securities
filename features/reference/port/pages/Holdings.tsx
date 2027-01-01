import { useEffect, useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { api, priceKeyOf, useApi, usePortfolio, type Bar, type HistoryResponse, type Listing, type Position, type Trade } from "@shared/api";
import { formatDay } from "@shared/format";
import { usePrices } from "@shared/market";
import { buildHistoricalPortfolioCurve, effectiveBookedTrades, evaluatePortfolio, type ValuatedPosition } from "@shared/portfolio/valuation";
import {
  Button,
  DataTable,
  DateRangeInputs,
  downloadCsv,
  EmptyState,
  ErrorState,
  LoadingRows,
  PriceChart,
  useOpenCommand,
  useSetActiveTicker,
  useSetSubpage,
  useWindowStatus,
  type Column,
  type SortState,
} from "@shared/ui";
import { priceStatus, type PriceView } from "../holdings";
import {
  buildNavHistoryCsv,
  buildPortfolioHoldingsCsv,
  buildTradesCsv,
  fetchAllPortfolioTrades,
} from "../portExport";
import { TickerView } from "./TickerView";
import "../port.css";

const fmtGbp = (n: number, signed = false): string => {
  const s = n < 0 ? "−" : signed && n > 0 ? "+" : "";
  return `${s}£${Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const fmtNum = (n: number | null, digits = 2): string => {
  if (n === null || !Number.isFinite(n)) return "–";
  return n.toLocaleString("en-GB", { minimumFractionDigits: digits, maximumFractionDigits: digits });
};

const fmtPct = (n: number | null, digits = 2, signed = false): string => {
  if (n === null || !Number.isFinite(n)) return "–";
  const s = n < 0 ? "−" : signed && n > 0 ? "+" : "";
  return `${s}${Math.abs(n).toFixed(digits)}%`;
};

const pnlClass = (n: number | null) => (n === null || Math.abs(n) < 1e-9 ? "muted" : n > 0 ? "up" : "down");

function sortFromOpt(value: string | undefined): SortState {
  switch (value) {
    case "qty":
      return { key: "quantity", dir: "desc" };
    case "cost":
      return { key: "totalCostGbp", dir: "desc" };
    case "pnl":
      return { key: "realisedPnlGbp", dir: "desc" };
    case "value":
      return { key: "marketValueGbp", dir: "desc" };
    case "upnl":
      return { key: "unrealisedPnlGbp", dir: "desc" };
    default:
      return { key: "symbol", dir: "asc" };
  }
}

interface CashRow {
  key: string;
  label: string;
  currency: string;
  balance: number;
  avgFx: number | null;
  liveFx: number | null;
  valueGbp: number;
  fxPnlGbp: number | null;
  fxPnlPct: number | null;
  symbol?: string;
}

export default function Holdings({ ticker, options }: FeaturePageProps) {
  if (ticker) return <TickerView ticker={ticker} />;
  return <PortfolioDashboard sort={options["sort"]} />;
}

const NAV_RANGES = ["1W", "1M", "3M", "6M", "YTD", "1Y", "ALL"] as const;
type NavRange = (typeof NAV_RANGES)[number] | "CUSTOM";

function navRangeCutoff(range: NavRange, anchorDate: string): string | null {
  if (range === "ALL" || range === "CUSTOM") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(anchorDate);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (range === "YTD") return `${d.getUTCFullYear()}-01-01`;
  if (range === "1W") d.setUTCDate(d.getUTCDate() - 7);
  else if (range === "1M") d.setUTCMonth(d.getUTCMonth() - 1);
  else if (range === "3M") d.setUTCMonth(d.getUTCMonth() - 3);
  else if (range === "6M") d.setUTCMonth(d.getUTCMonth() - 6);
  else if (range === "1Y") d.setUTCFullYear(d.getUTCFullYear() - 1);
  return d.toISOString().slice(0, 10);
}

function PortfolioDashboard({ sort }: { sort: string | undefined }) {
  const { portfolio, error: pError, retry } = usePortfolio();
  const setActiveTicker = useSetActiveTicker();
  const setSubpage = useSetSubpage();
  const openCommand = useOpenCommand();
  const [navRange, setNavRange] = useState<NavRange>("ALL");
  const [navFrom, setNavFrom] = useState<string>("");
  const [navTo, setNavTo] = useState<string>("");
  const [exportingTrades, setExportingTrades] = useState(false);

  const pid = portfolio?.portfolioId ?? null;
  const startingCapital = portfolio?.startingCapital ?? "10000";
  const inceptionDate = portfolio?.inceptionDate ?? null;
  const benchmarkSymbol = (portfolio?.benchmarkSymbol ?? "SPY").toUpperCase();

  const posRes = useApi<Position[]>(pid ? `/api/portfolio/${encodeURIComponent(pid)}/positions?all=1` : null);
  const trRes = useApi<Trade[]>(pid ? `/api/portfolio/${encodeURIComponent(pid)}/trades?limit=200` : null);

  const openPosRaw = useMemo(() => (posRes.data ?? []).filter((p) => Number(p.quantity) !== 0), [posRes.data]);
  const prices = usePrices(openPosRaw.map((p) => p.securityId));

  const trades = useMemo(() => trRes.data ?? [], [trRes.data]);
  const valuation = useMemo(
    () =>
      evaluatePortfolio({
        startingCapital,
        baseCurrency: portfolio?.baseCurrency ?? "GBP",
        trades,
        quotes: prices.quotes,
        fx: prices.fx,
      }),
    [startingCapital, portfolio?.baseCurrency, trades, prices.quotes, prices.fx],
  );

  // Load daily history for open equity holdings + FX pairs + benchmark for NAV vs Benchmark chart.
  const [posBars, setPosBars] = useState<Record<string, Bar[]>>({});
  const [fxBars, setFxBars] = useState<Record<string, Bar[]>>({});
  const [benchBars, setBenchBars] = useState<Bar[]>([]);

  const bookedTrades = useMemo(() => effectiveBookedTrades(trades), [trades]);

  const holdingKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of bookedTrades) {
      if (t.exchange.toUpperCase() === "CASH") continue;
      if (!map.has(t.securityId)) map.set(t.securityId, `${t.securityId}|${t.exchange.toUpperCase()}:${t.symbol.toUpperCase()}`);
    }
    for (const p of openPosRaw) {
      if (p.exchange === "CASH") continue;
      if (!map.has(p.securityId)) map.set(p.securityId, `${p.securityId}|${p.exchange}:${p.symbol}`);
    }
    return [...map.values()].slice(0, 30).sort().join(",");
  }, [bookedTrades, openPosRaw]);
  const fxCcyKey = useMemo(
    () =>
      [...new Set(trades.map((t) => (t.exchange === "CASH" ? t.symbol.toUpperCase() : t.currency.toUpperCase())))]
        .filter((c) => c !== "GBP" && c !== "GBX")
        .sort()
        .join(","),
    [trades],
  );

  useEffect(() => {
    const items = holdingKey
      ? holdingKey.split(",").map((s) => {
          const [secId, lid] = s.split("|");
          return { secId: secId!, lid: lid! };
        })
      : [];
    const fxCcys = fxCcyKey ? fxCcyKey.split(",").filter(Boolean) : [];
    if (items.length === 0 && !benchmarkSymbol) return;
    let cancelled = false;
    void Promise.all([
      Promise.all(
        items.map(async ({ secId, lid }) => {
          try {
            const res = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(lid)}`);
            return [secId, res.bars] as const;
          } catch {
            return [secId, [] as Bar[]] as const;
          }
        }),
      ),
      Promise.all(
        fxCcys.map(async (ccy) => {
          try {
            const res = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(`FX:${ccy}GBP`)}`);
            return [ccy, res.bars] as const;
          } catch {
            return [ccy, [] as Bar[]] as const;
          }
        }),
      ),
      (async () => {
        try {
          const listings = await api.get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(benchmarkSymbol)}`);
          const lid = listings[0] ? priceKeyOf(listings[0]) : benchmarkSymbol;
          const res = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(lid)}`);
          return res.bars;
        } catch {
          return [] as Bar[];
        }
      })(),
    ]).then(([pEntries, fEntries, bBars]) => {
      if (cancelled) return;
      setPosBars(Object.fromEntries(pEntries));
      setFxBars(Object.fromEntries(fEntries));
      setBenchBars(bBars);
    });
    return () => {
      cancelled = true;
    };
  }, [holdingKey, fxCcyKey, benchmarkSymbol]);

  const { fullCurve, navCurve, benchCurve, benchReturnPct } = useMemo(() => {
    const earliestTrade = bookedTrades[0]?.tradeDate ?? null;
    const start = inceptionDate ?? earliestTrade;
    const dateSet = new Set<string>();
    for (const bars of Object.values(posBars)) for (const b of bars) dateSet.add(b.date);
    for (const b of benchBars) dateSet.add(b.date);
    if (dateSet.size === 0) {
      for (const t of bookedTrades) dateSet.add(t.tradeDate);
    }
    const dates = [...dateSet].filter((d) => !start || d >= start).sort();
    const fullCurve = buildHistoricalPortfolioCurve({
      startingCapital,
      baseCurrency: portfolio?.baseCurrency ?? "GBP",
      inceptionDate: start,
      trades,
      dates,
      posBarsBySecId: posBars,
      fxBarsByCcy: fxBars,
      liveFx: prices.fx,
    });

    let sliced = fullCurve;
    if (navRange === "CUSTOM" && fullCurve.length > 0) {
      const safeTo = /^\d{4}-\d{2}-\d{2}$/.test(navTo) ? navTo : fullCurve[fullCurve.length - 1]!.date;
      const safeFrom = /^\d{4}-\d{2}-\d{2}$/.test(navFrom) ? navFrom : fullCurve[0]!.date;
      const lo = safeFrom <= safeTo ? safeFrom : safeTo;
      const hi = safeFrom <= safeTo ? safeTo : safeFrom;
      let prior: (typeof fullCurve)[number] | null = null;
      const inside: typeof fullCurve = [];
      for (const pt of fullCurve) {
        if (pt.date < lo) prior = pt;
        else if (pt.date <= hi) inside.push(pt);
      }
      sliced = inside.length > 0 ? (prior ? [prior, ...inside] : inside) : prior ? [prior] : fullCurve.slice(-1);
    } else if (navRange !== "ALL" && fullCurve.length > 0) {
      const anchor = fullCurve[fullCurve.length - 1]!.date;
      const cutoff = navRangeCutoff(navRange, anchor);
      if (cutoff) {
        let prior: (typeof fullCurve)[number] | null = null;
        const inside: typeof fullCurve = [];
        for (const pt of fullCurve) {
          if (pt.date < cutoff) prior = pt;
          else inside.push(pt);
        }
        sliced = inside.length > 0 ? (prior ? [prior, ...inside] : inside) : prior ? [prior] : fullCurve.slice(-1);
      }
    }

    const baseNav = sliced[0]?.navGbp ?? 0;
    const navPts =
      baseNav > 0
        ? sliced.map((c) => ({ date: c.date, value: (c.navGbp / baseNav) * 100 }))
        : sliced.map((c) => ({ date: c.date, value: c.twrIndex }));

    let bPts: { date: string; value: number }[] = [];
    let bRet: number | null = null;
    const rangeStart = sliced[0]?.date ?? start;
    const rangeEnd = sliced[sliced.length - 1]?.date ?? null;
    const benchFiltered = benchBars
      .filter((b) => Number.isFinite(b.close) && b.close > 0 && (!rangeStart || b.date >= rangeStart) && (!rangeEnd || navRange !== "CUSTOM" || b.date <= rangeEnd))
      .sort((a, b) => a.date.localeCompare(b.date));
    if (benchFiltered.length >= 2 && benchFiltered[0]!.close > 0) {
      const base = benchFiltered[0]!.close;
      bPts = benchFiltered.map((b) => ({ date: b.date, value: (b.close / base) * 100 }));
      bRet = (benchFiltered[benchFiltered.length - 1]!.close / base - 1) * 100;
    }
    return { fullCurve, navCurve: navPts, benchCurve: bPts, benchReturnPct: bRet };
  }, [bookedTrades, trades, inceptionDate, startingCapital, portfolio?.baseCurrency, posBars, benchBars, fxBars, prices.fx, navRange, navFrom, navTo]);

  const handleExportHoldings = (orderedEquities?: ValuatedPosition[]) => {
    downloadCsv("port-holdings", buildPortfolioHoldingsCsv(valuation, orderedEquities));
  };

  const handleExportNav = () => {
    if (fullCurve.length === 0) return;
    downloadCsv("port-nav-history", buildNavHistoryCsv(fullCurve, benchBars, benchmarkSymbol));
  };

  const handleExportTrades = async () => {
    if (!pid || exportingTrades) return;
    setExportingTrades(true);
    try {
      const allTrades = await fetchAllPortfolioTrades(pid, trades);
      downloadCsv("port-trades", buildTradesCsv(allTrades));
    } finally {
      setExportingTrades(false);
    }
  };

  const view: PriceView = useMemo(
    () => ({ quotes: prices.quotes, missing: prices.missing, fx: prices.fx, loaded: prices.loaded || prices.error !== null }),
    [prices.quotes, prices.missing, prices.fx, prices.loaded, prices.error],
  );
  const status = useMemo(
    () => priceStatus(openPosRaw, view, prices.fetchedAt),
    [openPosRaw, view, prices.fetchedAt],
  );
  useWindowStatus({ ...status, rows: valuation.openPositions.length, updatedAt: posRes.updatedAt });

  const holdingCols: Column<ValuatedPosition>[] = useMemo(
    () => [
      {
        key: "side",
        header: "Side",
        sortValue: (p) => p.side,
        render: (p) => (
          <span className={`port-badge ${p.side === "SHORT" ? "port-badge--short" : "port-badge--long"}`}>
            {p.side}
          </span>
        ),
      },
      {
        key: "symbol",
        header: "Symbol",
        sortValue: (p) => p.symbol,
        render: (p) => (
          <button type="button" className="rs-link" onClick={() => setActiveTicker(p.symbol)}>
            <strong>{p.symbol}</strong>
          </button>
        ),
      },
      { key: "currency", header: "Ccy", sortValue: (p) => p.currency, render: (p) => p.currency },
      { key: "quantity", header: "Shares", numeric: true, sortValue: (p) => p.quantity, render: (p) => fmtNum(p.quantity, 4) },
      { key: "avgCostLocal", header: "Local AVCO", numeric: true, sortValue: (p) => p.avgCostLocal, render: (p) => fmtNum(p.avgCostLocal, 2) },
      { key: "avgCostGbp", header: "GBP AVCO", numeric: true, sortValue: (p) => p.avgCostGbp, render: (p) => fmtGbp(p.avgCostGbp) },
      {
        key: "livePriceLocal",
        header: "Live Px",
        numeric: true,
        sortValue: (p) => p.livePriceLocal,
        render: (p) => (
          <span title={p.livePriceSource ? `Source: ${p.livePriceSource}` : undefined}>
            {fmtNum(p.livePriceLocal, 2)}
            {p.livePriceSource === "avco" && <span className="muted"> *</span>}
          </span>
        ),
      },
      {
        key: "liveFxToGbp",
        header: "FX to GBP",
        numeric: true,
        sortValue: (p) => p.liveFxToGbp,
        render: (p) => (
          <span
            title={
              p.liveFxToGbp && p.liveFxToGbp > 0
                ? `1 ${p.currency} = ${p.liveFxToGbp.toFixed(5)} GBP | 1 GBP = ${(1 / p.liveFxToGbp).toFixed(4)} ${p.currency}`
                : undefined
            }
          >
            {fmtNum(p.liveFxToGbp, 4)}
          </span>
        ),
      },
      { key: "marketValueGbp", header: "Mkt Val (£)", csvHeader: "Mkt Val (GBP)", numeric: true, sortValue: (p) => p.marketValueGbp, render: (p) => fmtGbp(p.marketValueGbp) },
      { key: "weightNavPct", header: "Wt % NAV", numeric: true, sortValue: (p) => p.weightNavPct, render: (p) => fmtPct(p.weightNavPct, 2) },
      {
        key: "unrealisedPnlGbp",
        header: "Unreal. (£)",
        csvHeader: "Unreal. (GBP)",
        numeric: true,
        sortValue: (p) => p.unrealisedPnlGbp,
        render: (p) => <span className={pnlClass(p.unrealisedPnlGbp)}>{fmtGbp(p.unrealisedPnlGbp, true)}</span>,
      },
      {
        key: "unrealisedPnlPct",
        header: "Unreal. %",
        numeric: true,
        sortValue: (p) => p.unrealisedPnlPct,
        render: (p) => <span className={pnlClass(p.unrealisedPnlPct)}>{fmtPct(p.unrealisedPnlPct, 2, true)}</span>,
      },
      {
        key: "realisedPnlGbp",
        header: "Real. (£)",
        csvHeader: "Real. (GBP)",
        numeric: true,
        sortValue: (p) => p.realisedPnlGbp,
        render: (p) => <span className={pnlClass(p.realisedPnlGbp)}>{fmtGbp(p.realisedPnlGbp, true)}</span>,
      },
      {
        key: "localReturnPct",
        header: "Local %",
        numeric: true,
        sortValue: (p) => p.localReturnPct,
        render: (p) => <span className={pnlClass(p.localReturnPct)}>{fmtPct(p.localReturnPct, 2, true)}</span>,
      },
      {
        key: "fxImpactPct",
        header: "FX %",
        numeric: true,
        sortValue: (p) => p.fxImpactPct,
        render: (p) => <span className={pnlClass(p.fxImpactPct)}>{fmtPct(p.fxImpactPct, 2, true)}</span>,
      },
      {
        key: "totalGbpReturnPct",
        header: "Total GBP %",
        numeric: true,
        sortValue: (p) => p.totalGbpReturnPct,
        render: (p) => <span className={pnlClass(p.totalGbpReturnPct)}>{fmtPct(p.totalGbpReturnPct, 2, true)}</span>,
      },
      {
        key: "actions",
        header: "Quick Trade",
        csvExclude: true,
        render: (p) => {
          const isShort = p.side === "SHORT";
          const absQty = Math.abs(p.quantity);
          const trimQty = Number((absQty / 2).toFixed(5));
          const flipQty = Number((absQty * 2).toFixed(5));
          return (
            <div className="rs-actions">
              <Button onClick={() => openCommand("TRADE", { ticker: p.symbol, options: { side: isShort ? "short" : "buy" } })}>Add</Button>
              <Button onClick={() => openCommand("TRADE", { ticker: p.symbol, options: { side: isShort ? "cover" : "sell", qty: String(trimQty) } })}>Trim</Button>
              <Button onClick={() => openCommand("TRADE", { ticker: p.symbol, options: { side: isShort ? "cover" : "sell", qty: String(absQty) } })}>Close</Button>
              <Button onClick={() => openCommand("TRADE", { ticker: p.symbol, options: { side: isShort ? "cover" : "sell", qty: String(flipQty) } })}>Flip</Button>
            </div>
          );
        },
      },
    ],
    [openCommand, setActiveTicker],
  );

  const cashRows: CashRow[] = useMemo(() => {
    const out: CashRow[] = [
      {
        key: "home-free",
        label: "GBP Free Cash",
        currency: "GBP",
        balance: valuation.freeCashGbp,
        avgFx: 1,
        liveFx: 1,
        valueGbp: valuation.freeCashGbp,
        fxPnlGbp: null,
        fxPnlPct: null,
      },
    ];
    if (valuation.shortProceedsGbp > 0.005) {
      out.push({
        key: "home-short",
        label: "Short Proceeds (GBP, segregated)",
        currency: "GBP",
        balance: valuation.shortProceedsGbp,
        avgFx: 1,
        liveFx: 1,
        valueGbp: valuation.shortProceedsGbp,
        fxPnlGbp: null,
        fxPnlPct: null,
      });
    }
    for (const c of valuation.cashPositions) {
      out.push({
        key: c.securityId,
        label: `CASH:${c.symbol}`,
        currency: c.symbol,
        balance: c.quantity,
        avgFx: c.avgCostLocal,
        liveFx: c.livePriceLocal,
        valueGbp: c.marketValueGbp,
        fxPnlGbp: c.unrealisedPnlGbp,
        fxPnlPct: c.fxImpactPct,
        symbol: c.symbol,
      });
    }
    return out;
  }, [valuation]);

  const cashCols: Column<CashRow>[] = useMemo(
    () => [
      { key: "label", header: "Account", sortValue: (r) => r.label, render: (r) => <strong>{r.label}</strong> },
      { key: "currency", header: "Ccy", sortValue: (r) => r.currency, render: (r) => r.currency },
      { key: "balance", header: "Balance", numeric: true, sortValue: (r) => r.balance, render: (r) => fmtNum(r.balance, 2) },
      { key: "avgFx", header: "AVCO FX", numeric: true, sortValue: (r) => r.avgFx, render: (r) => fmtNum(r.avgFx, 4) },
      { key: "liveFx", header: "Live FX", numeric: true, sortValue: (r) => r.liveFx, render: (r) => fmtNum(r.liveFx, 4) },
      { key: "valueGbp", header: "Value (£)", csvHeader: "Value (GBP)", numeric: true, sortValue: (r) => r.valueGbp, render: (r) => fmtGbp(r.valueGbp) },
      {
        key: "fxPnlGbp",
        header: "FX P&L (£)",
        csvHeader: "FX P&L (GBP)",
        numeric: true,
        sortValue: (r) => r.fxPnlGbp,
        render: (r) => (r.fxPnlGbp === null ? "–" : <span className={pnlClass(r.fxPnlGbp)}>{fmtGbp(r.fxPnlGbp, true)}</span>),
      },
      {
        key: "fxPnlPct",
        header: "FX %",
        numeric: true,
        sortValue: (r) => r.fxPnlPct,
        render: (r) => (r.fxPnlPct === null ? "–" : <span className={pnlClass(r.fxPnlPct)}>{fmtPct(r.fxPnlPct, 2, true)}</span>),
      },
    ],
    [],
  );

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (posRes.error && !posRes.data) return <ErrorState message="Could not load holdings." details={posRes.error.message} onRetry={posRes.reload} />;
  if (trRes.error && !trRes.data) return <ErrorState message="Could not load trades." details={trRes.error.message} onRetry={trRes.reload} />;
  if (!portfolio || !posRes.data || !trRes.data) return <LoadingRows />;

  const allocDenom =
    Math.max(0, valuation.freeCashGbp) +
    Math.max(0, valuation.longMarketValueGbp - valuation.foreignCashGbp) +
    Math.max(0, valuation.shortMarketValueGbp) +
    Math.max(0, valuation.foreignCashGbp) || 1;
  const pct = (v: number) => `${Math.max(0, (v / allocDenom) * 100).toFixed(1)}%`;

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Holdings — {portfolio.name}</h2>
          <div className="rs-head__sub">
            Start {fmtGbp(valuation.startingCapitalGbp)}
            {inceptionDate ? ` · Inception ${inceptionDate}` : ""} · Benchmark {benchmarkSymbol}
          </div>
        </div>
        <div className="rs-actions">
          <Button primary onClick={() => openCommand("TRADE")}>New Trade</Button>
          <Button onClick={() => openCommand("TRADE", { subpage: "FX" })}>Trade FX</Button>
          <Button onClick={() => handleExportHoldings()}>Export Holdings CSV</Button>
          <Button onClick={handleExportNav} disabled={fullCurve.length === 0}>Export NAV CSV</Button>
          <Button onClick={() => void handleExportTrades()} disabled={exportingTrades || trades.length === 0}>
            {exportingTrades ? "Exporting..." : "Export Trades CSV"}
          </Button>
          {valuation.closedPositions.length > 0 && (
            <Button onClick={() => setSubpage("CLOSED")}>
              Closed ({valuation.closedPositions.length})
            </Button>
          )}
          <Button onClick={() => setSubpage("SETTINGS")}>Settings</Button>
          <Button onClick={() => openCommand("ATTR")}>Performance</Button>
        </div>
      </div>

      <div className="rs-strip" data-testid="port-kpi-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Total NAV</span>
          <span className="rs-cell__value">{fmtGbp(valuation.totalNavGbp)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Free Cash</span>
          <span className="rs-cell__value">{fmtGbp(valuation.freeCashGbp)}</span>
          <span className="muted" style={{ fontSize: 10 }}>{fmtPct(valuation.cashAllocPctOfCapital, 1)} of cap</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Short Proceeds</span>
          <span className="rs-cell__value">{fmtGbp(valuation.shortProceedsGbp)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Foreign Cash</span>
          <span className="rs-cell__value">{fmtGbp(valuation.foreignCashGbp)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Total Return</span>
          <span className={`rs-cell__value ${pnlClass(valuation.totalReturnGbp)}`}>
            {fmtGbp(valuation.totalReturnGbp, true)}
          </span>
          <span className={pnlClass(valuation.totalReturnPct)} style={{ fontSize: 10 }}>
            {fmtPct(valuation.totalReturnPct, 2, true)}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Realised P&amp;L</span>
          <span className={`rs-cell__value ${pnlClass(valuation.totalRealisedPnlGbp)}`}>
            {fmtGbp(valuation.totalRealisedPnlGbp, true)}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Gross Exposure</span>
          <span className="rs-cell__value">{fmtGbp(valuation.grossExposureGbp)}</span>
          <span className="muted" style={{ fontSize: 10 }}>{fmtPct(valuation.grossExposurePct, 1)} NAV</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Net Exposure</span>
          <span className="rs-cell__value">{fmtGbp(valuation.netExposureGbp)}</span>
          <span className="muted" style={{ fontSize: 10 }}>{fmtPct(valuation.netExposurePct, 1)} NAV</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">{benchmarkSymbol} Since Incep.</span>
          <span className={`rs-cell__value ${pnlClass(benchReturnPct)}`}>
            {fmtPct(benchReturnPct, 2, true)}
          </span>
        </div>
      </div>

      <div className="rs-grid2">
        <div className="rs-card">
          <h3 className="rs-card__title">Allocation &amp; Currency Exposure</h3>
          <div className="port-bar" role="img" aria-label="Portfolio allocation bar">
            <div className="port-bar__seg port-bar__seg--cash" style={{ width: pct(valuation.freeCashGbp) }} title={`Free Cash: ${fmtGbp(valuation.freeCashGbp)}`} />
            <div className="port-bar__seg port-bar__seg--long" style={{ width: pct(Math.max(0, valuation.longMarketValueGbp - valuation.foreignCashGbp)) }} title={`Long Equities: ${fmtGbp(valuation.longMarketValueGbp - valuation.foreignCashGbp)}`} />
            <div className="port-bar__seg port-bar__seg--fx" style={{ width: pct(Math.max(0, valuation.foreignCashGbp)) }} title={`Foreign Cash: ${fmtGbp(valuation.foreignCashGbp)}`} />
            <div className="port-bar__seg port-bar__seg--short" style={{ width: pct(valuation.shortMarketValueGbp) }} title={`Shorts: ${fmtGbp(valuation.shortMarketValueGbp)}`} />
          </div>
          <div className="port-legend">
            <span className="port-legend__item"><span className="port-legend__swatch port-bar__seg--cash" />Cash {fmtGbp(valuation.freeCashGbp)}</span>
            <span className="port-legend__item"><span className="port-legend__swatch port-bar__seg--long" />Longs {fmtGbp(Math.max(0, valuation.longMarketValueGbp - valuation.foreignCashGbp))}</span>
            <span className="port-legend__item"><span className="port-legend__swatch port-bar__seg--fx" />FX Cash {fmtGbp(valuation.foreignCashGbp)}</span>
            <span className="port-legend__item"><span className="port-legend__swatch port-bar__seg--short" />Shorts {fmtGbp(valuation.shortMarketValueGbp)}</span>
          </div>
          <div className="port-ccy-rows">
            {valuation.currencyBreakdown.map((row) => (
              <div key={row.currency} className="port-ccy-row">
                <strong>{row.currency}</strong>
                <div className="port-ccy-track">
                  <div className="port-ccy-fill" style={{ width: `${Math.min(100, Math.abs(row.weightNavPct)).toFixed(1)}%` }} />
                </div>
                <span style={{ textAlign: "right" }}>{fmtGbp(row.valueGbp)}</span>
                <span className="muted" style={{ textAlign: "right" }}>{fmtPct(row.weightNavPct, 1)}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="rs-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
            <h3 className="rs-card__title" style={{ margin: 0 }}>
              Portfolio NAV vs {benchmarkSymbol} (Indexed to 100 · {navRange})
            </h3>
            <div className="rs-group" role="group" aria-label="NAV chart period">
              {NAV_RANGES.map((r) => (
                <Button
                  key={r}
                  className={navRange === r ? "rs-on" : "rs-off"}
                  aria-pressed={navRange === r}
                  onClick={() => {
                    setNavRange(r);
                    setNavFrom("");
                    setNavTo("");
                  }}
                >
                  {r}
                </Button>
              ))}
              <DateRangeInputs
                label="Dates"
                ariaLabelPrefix="NAV chart"
                from={navFrom || fullCurve[0]?.date || ""}
                to={navTo || fullCurve[fullCurve.length - 1]?.date || ""}
                active={navRange === "CUSTOM"}
                onChange={(f, t) => {
                  setNavFrom(f);
                  setNavTo(t);
                  setNavRange("CUSTOM");
                }}
                onClear={() => {
                  setNavRange("ALL");
                  setNavFrom("");
                  setNavTo("");
                }}
              />
              <Button onClick={handleExportNav} disabled={fullCurve.length === 0} aria-label="Export full NAV history CSV">
                Export CSV
              </Button>
            </div>
          </div>
          {navCurve.length < 2 ? (
            <EmptyState>Book trades and load price history to plot performance versus {benchmarkSymbol}.</EmptyState>
          ) : (
            <PriceChart
              ariaLabel={`Portfolio NAV indexed versus ${benchmarkSymbol} (${navRange}${navCurve[0] ? `, from ${formatDay(navCurve[0].date)}` : ""})`}
              height={180}
              valueFormat={(n) => n.toFixed(1)}
              horizontalLines={[{ value: 100, label: "Base", tone: "muted" }]}
              series={[
                { label: "Portfolio NAV", points: navCurve, tone: "primary" },
                ...(benchCurve.length >= 2
                  ? [{ label: benchmarkSymbol, points: benchCurve, tone: "secondary" as const, dashed: true }]
                  : []),
              ]}
            />
          )}
        </div>
      </div>

      <h3 className="page__subheading">Holdings ({valuation.openPositions.length})</h3>
      {valuation.openPositions.length === 0 ? (
        <EmptyState>No holdings yet. Book a trade with TRADE.</EmptyState>
      ) : (
        <DataTable
          label="Holdings"
          columns={holdingCols}
          rows={valuation.openPositions}
          rowKey={(p) => p.securityId}
          initialSort={sortFromOpt(sort)}
          onRowClick={(p) => setActiveTicker(p.symbol)}
          exportCsv="port-holdings"
          onExportCsv={handleExportHoldings}
        />
      )}

      <div className="rs-head" style={{ marginTop: 12 }}>
        <h3 className="page__subheading" style={{ margin: 0 }}>Cash &amp; FX</h3>
        <Button onClick={() => openCommand("TRADE", { subpage: "FX" })}>Trade FX</Button>
      </div>
      <DataTable
        label="Cash and FX"
        columns={cashCols}
        rows={cashRows}
        rowKey={(r) => r.key}
        exportCsv="port-cash-fx"
      />
    </div>
  );
}
