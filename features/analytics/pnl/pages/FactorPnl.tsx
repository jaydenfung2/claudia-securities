import { useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatMoney, formatPct, formatTimestamp, todayUk } from "@shared/format";
import {
  MACRO_FACTOR_META,
  MARKET_PROXIES,
  resolveSectorEtf,
  type MacroFactorKey,
  type MarketProxy,
} from "@features/analytics/risk/factorMath";
import { useFactorSeries } from "@features/analytics/risk/useRiskData";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  TickerLink,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { DivergingBarChart, fmtSignedGbp, WindowSelector } from "../components";
import { computeFactorPnl, type FactorPnlDriverRow, type StockFactorPnlRow } from "../factorPnlMath";
import { parsePnlWindow, type PnlWindow } from "../pnlMath";
import { usePnlData } from "../usePnlData";
import "../pnl.css";

const MACRO_ORDER: readonly MacroFactorKey[] = ["rates", "usd", "credit"];

export default function FactorPnl({ ticker, options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const windowKey = parsePnlWindow(options["window"]);

  const [marketProxy, setMarketProxy] = useState<MarketProxy>("SPY");
  const [macros, setMacros] = useState<Record<MacroFactorKey, boolean>>({
    rates: true,
    usd: true,
    credit: true,
  });

  const enabledMacros = useMemo(
    () => MACRO_ORDER.filter((k) => macros[k]),
    [macros],
  );

  const data = usePnlData(windowKey, ticker);

  const factorSyms = useMemo(() => {
    const syms = new Set<string>([marketProxy]);
    for (const sec of Object.values(data.sectorsBySymbol)) {
      syms.add(resolveSectorEtf(sec ?? null, null));
    }
    for (const key of enabledMacros) {
      for (const s of MACRO_FACTOR_META[key].symbols) syms.add(s);
    }
    return [...syms];
  }, [marketProxy, data.sectorsBySymbol, enabledMacros]);

  const factorState = useFactorSeries(factorSyms, windowKey === "SI" ? 756 : 252);

  const result = useMemo(() => {
    if (data.trades.length === 0) return null;
    const filteredTrades = ticker
      ? data.trades.filter((t) => t.symbol.trim().toUpperCase() === ticker.trim().toUpperCase())
      : data.trades;
    if (filteredTrades.length === 0) return null;
    return computeFactorPnl({
      windowKey,
      refDateIso: todayUk(),
      inceptionDateIso: data.inceptionDate,
      trades: filteredTrades,
      posBarsBySecId: data.posBarsBySecId,
      fxBarsByCcy: data.fxHistByCcy,
      quotes: data.quotes,
      liveFx: data.fxLive,
      factorSeries: factorState.series,
      sectorBySymbol: data.sectorsBySymbol,
      navGbp: data.valuation?.totalNavGbp ?? 0,
      marketProxy,
      enabledMacros,
    });
  }, [
    windowKey,
    ticker,
    data.inceptionDate,
    data.trades,
    data.posBarsBySecId,
    data.fxHistByCcy,
    data.quotes,
    data.fxLive,
    data.sectorsBySymbol,
    data.valuation?.totalNavGbp,
    factorState.series,
    marketProxy,
    enabledMacros,
  ]);

  useWindowStatus({
    source: `Factor P&L day-by-day (${windowKey} · ${marketProxy}${factorState.loading ? " · loading factors..." : ""})`,
    rows: result?.stockRows.length ?? null,
    updatedAt: data.updatedAt,
    stale: data.anyStale,
  });

  const onWindowChange = (w: PnlWindow) => setOptions({ window: w });
  const toggleMacro = (k: MacroFactorKey) => setMacros((prev) => ({ ...prev, [k]: !prev[k] }));

  const chartData = useMemo(
    () => (result?.driverRows ?? []).map((r) => ({ label: r.shortLabel, value: r.pnlGbp })),
    [result],
  );

  const driverCols: Column<FactorPnlDriverRow>[] = [
    { key: "label", header: "P&L Driver", sortValue: (r) => r.label, render: (r) => <strong>{r.label}</strong> },
    { key: "kind", header: "Type", sortValue: (r) => r.kind, render: (r) => <span className="rs-tag">{r.kind}</span> },
    {
      key: "beta",
      header: "Avg β",
      numeric: true,
      sortValue: (r) => r.avgBeta,
      render: (r) => (r.avgBeta !== null ? `${r.avgBeta.toFixed(2)}x` : <span className="rs-muted">—</span>),
    },
    {
      key: "fret",
      header: "Factor Ret %",
      numeric: true,
      sortValue: (r) => r.factorReturnPct,
      render: (r) =>
        r.factorReturnPct !== null ? (
          <span className={r.factorReturnPct >= 0 ? "rs-up" : "rs-down"}>
            {formatPct(r.factorReturnPct, { signed: true })}
          </span>
        ) : (
          <span className="rs-muted">—</span>
        ),
    },
    { key: "pnl", header: "P&L (GBP)", numeric: true, sortValue: (r) => r.pnlGbp, render: (r) => fmtSignedGbp(r.pnlGbp) },
    {
      key: "bps",
      header: "bps",
      numeric: true,
      sortValue: (r) => r.contribBps,
      render: (r) =>
        r.contribBps !== null ? (
          <span className={r.contribBps >= 0 ? "rs-up" : "rs-down"}>
            {r.contribBps >= 0 ? "+" : ""}
            {r.contribBps.toFixed(1)}
          </span>
        ) : (
          <span className="rs-muted">—</span>
        ),
    },
    {
      key: "share",
      header: "Share %",
      numeric: true,
      sortValue: (r) => r.shareOfTotalPct,
      render: (r) => (r.shareOfTotalPct !== null ? `${r.shareOfTotalPct.toFixed(1)}%` : <span className="rs-muted">—</span>),
    },
  ];

  const stockCols: Column<StockFactorPnlRow>[] = [
    {
      key: "symbol",
      header: "Ticker",
      sortValue: (r) => r.symbol,
      render: (r) => (
        <span className="rs-actions">
          <TickerLink symbol={r.symbol} />
          {r.closed && <span className="rs-tag">CLOSED</span>}
        </span>
      ),
    },
    { key: "etf", header: "Sector ETF", sortValue: (r) => r.sectorEtf, render: (r) => r.sectorEtf },
    { key: "heldDays", header: "Held Days", numeric: true, sortValue: (r) => r.heldDays, render: (r) => `${r.heldDays}d` },
    { key: "avgExp", header: "Avg Exp", numeric: true, sortValue: (r) => r.avgExposureGbp, render: (r) => formatMoney(r.avgExposureGbp, "GBP") },
    { key: "mkt", header: "Market", numeric: true, sortValue: (r) => r.marketPnlGbp, render: (r) => fmtSignedGbp(r.marketPnlGbp) },
    { key: "ind", header: "Industry", numeric: true, sortValue: (r) => r.industryPnlGbp, render: (r) => fmtSignedGbp(r.industryPnlGbp) },
    { key: "mac", header: "Macro", numeric: true, sortValue: (r) => r.macroPnlGbp, render: (r) => fmtSignedGbp(r.macroPnlGbp) },
    { key: "alpha", header: "Alpha", numeric: true, sortValue: (r) => r.alphaPnlGbp, render: (r) => fmtSignedGbp(r.alphaPnlGbp) },
    { key: "fx", header: "FX", numeric: true, sortValue: (r) => r.fxPnlGbp, render: (r) => fmtSignedGbp(r.fxPnlGbp) },
    { key: "total", header: "Total (GBP)", numeric: true, sortValue: (r) => r.totalPnlGbp, render: (r) => fmtSignedGbp(r.totalPnlGbp) },
    {
      key: "beta",
      header: "β Mkt",
      numeric: true,
      sortValue: (r) => r.marketBeta,
      render: (r) => (r.marketBeta !== null ? r.marketBeta.toFixed(2) : "—"),
    },
    {
      key: "indBeta",
      header: "β Ind",
      numeric: true,
      sortValue: (r) => r.industryBeta,
      render: (r) => (r.industryBeta !== null ? r.industryBeta.toFixed(2) : "—"),
    },
    {
      key: "r2",
      header: "R²",
      numeric: true,
      sortValue: (r) => r.r2,
      render: (r) => (r.r2 !== null ? `${(r.r2 * 100).toFixed(0)}%` : "—"),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Factor P&amp;L Attribution — {windowKey === "SI" ? "Since Inception" : windowKey}{ticker ? ` (${ticker})` : ""}</h2>
          <span className="rs-head__sub">
            {data.portfolioName ?? "Portfolio"} · Day-by-day holdings replay (includes closed trades, zero attribution before buy)
            {result?.fromDate && result?.toDate ? ` · ${result.fromDate} to ${result.toDate}` : ""}
            {data.updatedAt ? ` · ${formatTimestamp(data.updatedAt)}` : ""}
          </span>
        </div>
        <div className="rs-actions">
          <Button onClick={data.reload} disabled={data.loading}>Refresh</Button>
          <Button onClick={() => setSubpage("")}>Summary</Button>
          <Button onClick={() => setSubpage("FX")}>FX Breakdown</Button>
          <Button onClick={() => setSubpage("SECTOR")}>Sector</Button>
        </div>
      </div>

      <div className="rs-controls">
        <WindowSelector value={windowKey} onChange={onWindowChange} />
        <div className="rs-group" role="group" aria-label="Market proxy">
          <span className="rs-group__label">Market</span>
          {MARKET_PROXIES.map((p) => (
            <Button key={p} className={marketProxy === p ? "rs-on" : undefined} onClick={() => setMarketProxy(p)}>
              {p}
            </Button>
          ))}
        </div>
        <div className="rs-group" role="group" aria-label="Macro factors">
          <span className="rs-group__label">Macro</span>
          {MACRO_ORDER.map((k) => (
            <Button key={k} className={macros[k] ? "rs-on" : undefined} onClick={() => toggleMacro(k)}>
              {MACRO_FACTOR_META[k].shortLabel}
            </Button>
          ))}
        </div>
      </div>

      {data.loading || (factorState.loading && !result?.observations) ? (
        <LoadingRows rows={8} />
      ) : data.error && !result ? (
        <ErrorState message="Could not load Factor P&L." details={data.error} onRetry={data.reload} />
      ) : !result || result.stockRows.length === 0 ? (
        <EmptyState>
          {ticker
            ? `No held days for ${ticker} during the ${windowKey} window.`
            : "No positions held during this window. Book a trade in TRADE or try a wider window."}
        </EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Total P&amp;L ({windowKey})</span>
              <span className="rs-cell__value">{fmtSignedGbp(result.totalPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Local Asset P&amp;L</span>
              <span className="rs-cell__value">{fmtSignedGbp(result.localPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Factor-Driven P&amp;L</span>
              <span className="rs-cell__value">{fmtSignedGbp(result.factorTotalPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Selection Alpha P&amp;L</span>
              <span className="rs-cell__value">{fmtSignedGbp(result.alphaPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">FX Translation</span>
              <span className="rs-cell__value">{fmtSignedGbp(result.fxPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Cross Term</span>
              <span className="rs-cell__value">{fmtSignedGbp(result.crossPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Avg Market Beta ({result.marketProxy})</span>
              <span className="rs-cell__value">{result.avgMarketBeta !== null ? `${result.avgMarketBeta.toFixed(2)}x` : "—"}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Active Days / Names</span>
              <span className="rs-cell__value">{result.observations}d / {result.stockRows.length}</span>
            </div>
          </div>

          {chartData.length > 0 && (
            <DivergingBarChart
              title={`Where P&L Came From — Day-by-Day Factor & FX Drivers (${windowKey})`}
              source={`Actual daily carried exposure vs ${result.marketProxy} · ${result.observations} trading days`}
              data={chartData}
              unit="GBP"
            />
          )}

          <div className="rs-card">
            <h3 className="rs-card__title">Factor &amp; Alpha P&amp;L Breakdown ({windowKey})</h3>
            <DataTable
              label="Factor P&L driver breakdown"
              columns={driverCols}
              rows={result.driverRows}
              rowKey={(r) => r.key}
              exportCsv={`pnl-factors-${windowKey.toLowerCase()}`}
            />
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">Per-Security Factor vs Alpha P&amp;L (Open &amp; Closed in Window)</h3>
            <DataTable
              label="Stock factor P&L attribution"
              columns={stockCols}
              rows={result.stockRows}
              rowKey={(r) => r.securityId}
              exportCsv={`pnl-factor-stocks-${windowKey.toLowerCase()}`}
            />
          </div>
        </>
      )}
    </div>
  );
}
