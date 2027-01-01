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
  XyChart,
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
  const optFrom = /^\d{4}-\d{2}-\d{2}$/.test(options["from"] ?? "") ? options["from"]! : "";
  const optTo = /^\d{4}-\d{2}-\d{2}$/.test(options["to"] ?? "") ? options["to"]! : "";
  const windowKey = optFrom || optTo ? "CUSTOM" : parsePnlWindow(options["window"]);

  const [marketProxy, setMarketProxy] = useState<MarketProxy>("SPY");
  const [macros, setMacros] = useState<Record<MacroFactorKey, boolean>>({
    rates: true,
    usd: true,
    credit: true,
  });
  const [selectedDriverKey, setSelectedDriverKey] = useState<string | null>(null);

  const enabledMacros = useMemo(
    () => MACRO_ORDER.filter((k) => macros[k]),
    [macros],
  );

  const data = usePnlData(windowKey, ticker, optFrom || null, optTo || null);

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

  const factorState = useFactorSeries(factorSyms, windowKey === "SI" || windowKey === "CUSTOM" ? 756 : 252);

  const result = useMemo(() => {
    if (data.trades.length === 0) return null;
    const filteredTrades = ticker
      ? data.trades.filter((t) => t.symbol.trim().toUpperCase() === ticker.trim().toUpperCase())
      : data.trades;
    if (filteredTrades.length === 0) return null;
    return computeFactorPnl({
      windowKey,
      refDateIso: todayUk(),
      customFrom: windowKey === "CUSTOM" ? optFrom || undefined : undefined,
      customTo: windowKey === "CUSTOM" ? optTo || undefined : undefined,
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
    optFrom,
    optTo,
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

  const onWindowChange = (w: PnlWindow) => setOptions({ window: w, from: null, to: null });
  const onCustomChange = (from: string, to: string) =>
    setOptions({ window: "CUSTOM", from: from || null, to: to || null });
  const toggleMacro = (k: MacroFactorKey) => setMacros((prev) => ({ ...prev, [k]: !prev[k] }));

  const selectedDriverRow = useMemo(
    () => (selectedDriverKey ? result?.driverRows.find((r) => r.key === selectedDriverKey) ?? null : null),
    [selectedDriverKey, result],
  );
  const selectedDriverCurve = useMemo(() => {
    if (!selectedDriverRow || !result) return [];
    return result.driverCumulativeByKey[selectedDriverRow.key] ?? [];
  }, [selectedDriverRow, result]);
  const selectedDriverTicks = useMemo(() => {
    const n = selectedDriverCurve.length;
    if (n === 0) return [];
    const step = Math.max(1, Math.floor((n - 1) / 4));
    const ticks: { x: number; label: string }[] = [];
    for (let i = 0; i < n; i += step) {
      ticks.push({ x: i, label: selectedDriverCurve[i]!.date.slice(2) });
    }
    if (ticks[ticks.length - 1]?.x !== n - 1) {
      ticks.push({ x: n - 1, label: selectedDriverCurve[n - 1]!.date.slice(2) });
    }
    return ticks;
  }, [selectedDriverCurve]);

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
        <WindowSelector
          value={windowKey}
          fromDate={result?.fromDate ?? data.fromDate}
          toDate={result?.toDate ?? data.toDate}
          customFrom={optFrom}
          customTo={optTo}
          onChange={onWindowChange}
          onCustomChange={onCustomChange}
        />
        <div className="rs-group" role="group" aria-label="Market proxy">
          <span className="rs-group__label">Market</span>
          {MARKET_PROXIES.map((p) => (
            <Button
              key={p}
              className={marketProxy === p ? "rs-on" : "rs-off"}
              aria-pressed={marketProxy === p}
              onClick={() => setMarketProxy(p)}
            >
              {p}
            </Button>
          ))}
        </div>
        <div className="rs-group" role="group" aria-label="Macro factors">
          <span className="rs-group__label">Macro</span>
          {MACRO_ORDER.map((k) => (
            <Button
              key={k}
              className={macros[k] ? "rs-on" : "rs-off"}
              aria-pressed={macros[k]}
              onClick={() => toggleMacro(k)}
            >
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

          {selectedDriverRow && selectedDriverCurve.length > 0 && (
            <div className="rs-card">
              <div className="rs-head" style={{ marginBottom: 4 }}>
                <h3 className="rs-card__title" style={{ margin: 0 }}>
                  Cumulative P&amp;L — {selectedDriverRow.label} (GBP)
                </h3>
                <Button onClick={() => setSelectedDriverKey(null)}>Close</Button>
              </div>
              <XyChart
                series={[
                  {
                    label: selectedDriverRow.shortLabel,
                    tone: selectedDriverRow.pnlGbp >= 0 ? "up" : "down",
                    points: selectedDriverCurve.map((pt, idx) => ({ x: idx, y: pt.pnlGbp, label: pt.date })),
                  },
                ]}
                xTicks={selectedDriverTicks}
                yFormat={(y) => formatMoney(y, "GBP")}
                zeroLine
                height={200}
                ariaLabel={`Cumulative P&L curve for ${selectedDriverRow.label}`}
              />
            </div>
          )}

          <div className="rs-card">
            <div className="rs-head" style={{ marginBottom: 4 }}>
              <h3 className="rs-card__title" style={{ margin: 0 }}>Factor &amp; Alpha P&amp;L Breakdown ({windowKey})</h3>
              <span className="rs-muted" style={{ fontSize: 11 }}>Click any row to plot cumulative GBP P&amp;L</span>
            </div>
            <DataTable
              label="Factor P&L driver breakdown"
              columns={driverCols}
              rows={result.driverRows}
              rowKey={(r) => r.key}
              selectedKey={selectedDriverKey}
              onRowClick={(r) => setSelectedDriverKey((prev) => (prev === r.key ? null : r.key))}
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
