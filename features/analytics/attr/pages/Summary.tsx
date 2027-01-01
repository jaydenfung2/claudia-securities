import { useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  DateRangeInputs,
  EmptyState,
  ErrorState,
  LoadingRows,
  PriceChart,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import {
  computeDrawdownSeries,
  computeMonthlyReturns,
  computePerfStats,
  computeRollingMetrics,
  computeTwr,
  computeXirr,
} from "../attrMath";
import type { MonthlyReturnRow } from "../types";
import { formatMoney, formatPct, formatRatio, RANGE_OPTIONS, rebaseCurve, useAttrData, type PositionSnapshot } from "../useAttrData";

const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export default function Summary({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const optFrom = /^\d{4}-\d{2}-\d{2}$/.test(options["from"] ?? "") ? options["from"]! : "";
  const optTo = /^\d{4}-\d{2}-\d{2}$/.test(options["to"] ?? "") ? options["to"]! : "";
  const data = useAttrData({ bench: options["bench"], range: options["range"], from: optFrom || undefined, to: optTo || undefined });
  const [snapFilter, setSnapFilter] = useState<"all" | "open" | "closed">("all");
  const closedSnapCount = useMemo(() => data.snapshots.filter((s) => s.closed).length, [data.snapshots]);
  const visibleSnapshots = useMemo(
    () =>
      snapFilter === "all"
        ? data.snapshots
        : data.snapshots.filter((s) => (snapFilter === "closed" ? s.closed : !s.closed)),
    [data.snapshots, snapFilter],
  );

  const stats = useMemo(() => computePerfStats(data.portfolioCurve), [data.portfolioCurve]);
  const benchStats = useMemo(() => computePerfStats(data.benchmarkCurve), [data.benchmarkCurve]);
  const twrPct = useMemo(() => computeTwr(data.periodReturns) * 100, [data.periodReturns]);
  const xirrVal = useMemo(() => computeXirr(data.cashflows), [data.cashflows]);
  const xirrPct = xirrVal !== null ? xirrVal * 100 : null;
  const drawdown = useMemo(() => computeDrawdownSeries(data.portfolioCurve), [data.portfolioCurve]);
  const monthlyRows = useMemo(() => computeMonthlyReturns(data.portfolioCurve), [data.portfolioCurve]);
  const rolling = useMemo(() => computeRollingMetrics(data.portfolioCurve, 21), [data.portfolioCurve]);

  const activeReturnPct = stats.totalReturnPct - benchStats.totalReturnPct;

  useWindowStatus({
    source: `Portfolio trades + market history vs ${data.selectedBenchmark.name}`,
    rows: data.portfolioCurve.length,
    updatedAt: null,
    stale: false,
  });

  const rebasedPort = useMemo(() => rebaseCurve(data.portfolioCurve, 100), [data.portfolioCurve]);
  const rebasedBench = useMemo(() => rebaseCurve(data.benchmarkCurve, 100), [data.benchmarkCurve]);

  const monthlyCols: Column<MonthlyReturnRow>[] = useMemo(
    () => [
      {
        key: "year",
        header: "Year",
        sortValue: (r) => r.year,
        render: (r) => <strong>{r.year}</strong>,
      },
      ...MONTH_LABELS.map(
        (label, idx): Column<MonthlyReturnRow> => ({
          key: `m${idx}`,
          header: label,
          numeric: true,
          sortValue: (r) => r.months[idx] ?? null,
          csvValue: (r) => {
            const v = r.months[idx];
            return v !== null && v !== undefined ? Number(v.toFixed(2)) : "";
          },
          render: (r) => {
            const v = r.months[idx];
            if (v === null || v === undefined) return <span className="rs-muted">—</span>;
            return <span className={v > 0 ? "rs-up" : v < 0 ? "rs-down" : "rs-muted"}>{formatPct(v, 1, true)}</span>;
          },
        }),
      ),
      {
        key: "ytd",
        header: "YTD",
        numeric: true,
        sortValue: (r) => r.ytdPct,
        csvValue: (r) => (r.ytdPct !== null ? Number(r.ytdPct.toFixed(2)) : ""),
        render: (r) => {
          if (r.ytdPct === null) return <span className="rs-muted">—</span>;
          return (
            <strong className={r.ytdPct > 0 ? "rs-up" : r.ytdPct < 0 ? "rs-down" : undefined}>
              {formatPct(r.ytdPct, 2, true)}
            </strong>
          );
        },
      },
    ],
    [],
  );

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Performance Summary — vs {data.selectedBenchmark.name}</h2>
          <div className="rs-head__sub">
            {stats.startDate && stats.endDate ? `${stats.startDate} to ${stats.endDate} · ${stats.observations} pts` : "Time-weighted & money-weighted analytics"}
          </div>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("FACTOR")}>Factor Attribution</Button>
          <Button onClick={() => setSubpage("BRINS")}>Brinson Attribution</Button>
          <Button onClick={() => setSubpage("EXPOS")}>Exposure</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Date range">
          <span className="rs-group__label">Range</span>
          {RANGE_OPTIONS.map((r) => (
            <Button
              key={r}
              className={data.range === r ? "rs-on" : "rs-off"}
              aria-pressed={data.range === r}
              onClick={() => setOptions({ range: r, from: null, to: null })}
            >
              {r}
            </Button>
          ))}
        </div>
        <DateRangeInputs
          label="Dates"
          ariaLabelPrefix="Performance"
          from={optFrom || data.fromDate || ""}
          to={optTo || data.toDate || ""}
          active={data.range === "CUSTOM"}
          onChange={(from, to) => setOptions({ range: "CUSTOM", from: from || null, to: to || null })}
          onClear={() => setOptions({ range: "1Y", from: null, to: null })}
        />
        <div className="rs-group" role="group" aria-label="Benchmark">
          <span className="rs-group__label">Benchmark</span>
          {data.benchmarks.map((b) => (
            <Button
              key={b.benchId}
              className={data.selectedBenchmark.benchId === b.benchId ? "rs-on" : "rs-off"}
              aria-pressed={data.selectedBenchmark.benchId === b.benchId}
              onClick={() => setOptions({ bench: b.name })}
            >
              {b.name}
            </Button>
          ))}
        </div>
      </div>

      {data.error && <ErrorState message="Could not load performance data." details={data.error} onRetry={data.reloadPortfolio} />}

      {data.loading && data.portfolioCurve.length === 0 ? (
        <LoadingRows rows={6} />
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">TWR</span>
              <span className={`rs-cell__value ${twrPct > 0 ? "rs-up" : twrPct < 0 ? "rs-down" : ""}`}>
                {formatPct(twrPct, 2, true)}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">XIRR</span>
              <span className={`rs-cell__value ${xirrPct !== null && xirrPct > 0 ? "rs-up" : xirrPct !== null && xirrPct < 0 ? "rs-down" : ""}`}>
                {formatPct(xirrPct, 2, true)}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Benchmark ({data.selectedBenchmark.name})</span>
              <span className="rs-cell__value">{formatPct(benchStats.totalReturnPct, 2, true)}</span>
            </div>
            <div className="rs-cell" title="Portfolio Return minus Benchmark Return over the selected period (outperformance or underperformance)">
              <span className="rs-cell__label">Active Return</span>
              <span className={`rs-cell__value ${activeReturnPct > 0 ? "rs-up" : activeReturnPct < 0 ? "rs-down" : ""}`}>
                {formatPct(activeReturnPct, 2, true)}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Ann. Return</span>
              <span className="rs-cell__value">{formatPct(stats.annualizedReturnPct, 2, true)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Ann. Vol</span>
              <span className="rs-cell__value">{formatPct(stats.annualizedVolPct, 2)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Sharpe</span>
              <span className="rs-cell__value">{formatRatio(stats.sharpe)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Sortino</span>
              <span className="rs-cell__value">{formatRatio(stats.sortino)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Max DD</span>
              <span className={`rs-cell__value ${stats.maxDrawdownPct < 0 ? "rs-down" : ""}`}>
                {formatPct(stats.maxDrawdownPct, 2)}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Win Rate</span>
              <span className="rs-cell__value">{formatPct(stats.winRatePct, 1)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Profit Factor</span>
              <span className="rs-cell__value">{formatRatio(stats.profitFactor)}</span>
            </div>
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">Cumulative Return (Indexed to 100)</h3>
            {rebasedPort.length === 0 ? (
              <EmptyState>No historical portfolio curve available for this range. Book trades or select a broader range.</EmptyState>
            ) : (
              <PriceChart
                ariaLabel={`Cumulative return curve versus ${data.selectedBenchmark.name}`}
                height={260}
                valueFormat={(n) => n.toFixed(1)}
                horizontalLines={[{ value: 100, label: "Base", tone: "muted" }]}
                series={[
                  { label: "Portfolio (TWR)", points: rebasedPort, tone: "primary" },
                  ...(rebasedBench.length > 0
                    ? [{ label: data.selectedBenchmark.name, points: rebasedBench, tone: "secondary" as const, dashed: true }]
                    : []),
                ]}
              />
            )}
          </div>

          <div className="rs-grid2">
            <div className="rs-card">
              <h3 className="rs-card__title">Underwater Drawdown (%)</h3>
              {drawdown.series.length === 0 ? (
                <EmptyState>No drawdown observations.</EmptyState>
              ) : (
                <PriceChart
                  ariaLabel="Portfolio underwater drawdown curve"
                  height={200}
                  valueFormat={(n) => `${n.toFixed(1)}%`}
                  horizontalLines={[{ value: 0, label: "Peak", tone: "muted" }]}
                  series={[{ label: "Drawdown %", points: drawdown.series, tone: "primary" }]}
                />
              )}
            </div>

            <div className="rs-card">
              <h3 className="rs-card__title">21-Day Rolling Volatility &amp; Sharpe</h3>
              {rolling.length === 0 ? (
                <EmptyState>Need at least 22 observations for rolling metrics.</EmptyState>
              ) : (
                <PriceChart
                  ariaLabel="Rolling 21-day annualized volatility"
                  height={200}
                  valueFormat={(n) => `${n.toFixed(1)}%`}
                  series={[
                    {
                      label: "Ann. Vol %",
                      points: rolling.map((r) => ({ date: r.date, value: r.volPct })),
                      tone: "primary",
                    },
                  ]}
                />
              )}
            </div>
          </div>

          <div className="rs-card">
            <div className="rs-head" style={{ marginBottom: 4 }}>
              <h3 className="rs-card__title" style={{ margin: 0 }}>Local Return vs FX Impact Attribution</h3>
              {closedSnapCount > 0 && (
                <div className="rs-group" role="group" aria-label="Attribution holding status">
                  {(
                    [
                      ["all", "All"],
                      ["open", "Open"],
                      ["closed", `Closed (${closedSnapCount})`],
                    ] as const
                  ).map(([k, lbl]) => (
                    <Button
                      key={k}
                      className={snapFilter === k ? "rs-on" : "rs-off"}
                      aria-pressed={snapFilter === k}
                      onClick={() => setSnapFilter(k)}
                    >
                      {lbl}
                    </Button>
                  ))}
                </div>
              )}
            </div>
            {visibleSnapshots.length === 0 ? (
              <EmptyState>No positions match the selected filter.</EmptyState>
            ) : (
              <DataTable<PositionSnapshot>
                label="Local vs FX return attribution"
                columns={[
                  {
                    key: "symbol",
                    header: "Symbol",
                    sortValue: (r) => r.symbol,
                    render: (r) => (
                      <span className="rs-actions">
                        <strong>{r.symbol}</strong>
                        {r.closed && <span className="rs-tag">CLOSED</span>}
                      </span>
                    ),
                  },
                  { key: "ccy", header: "Ccy", sortValue: (r) => r.currency, render: (r) => r.currency },
                  { key: "wt", header: "Weight %", numeric: true, sortValue: (r) => r.weightNav, render: (r) => formatPct(r.weightNav * 100, 2) },
                  {
                    key: "local",
                    header: "Local %",
                    numeric: true,
                    sortValue: (r) => r.localReturnPct,
                    render: (r) => <span className={(r.localReturnPct ?? 0) > 0 ? "rs-up" : (r.localReturnPct ?? 0) < 0 ? "rs-down" : "rs-muted"}>{formatPct(r.localReturnPct, 2, true)}</span>,
                  },
                  {
                    key: "fx",
                    header: "FX %",
                    numeric: true,
                    sortValue: (r) => r.fxImpactPct,
                    render: (r) => <span className={(r.fxImpactPct ?? 0) > 0 ? "rs-up" : (r.fxImpactPct ?? 0) < 0 ? "rs-down" : "rs-muted"}>{formatPct(r.fxImpactPct, 2, true)}</span>,
                  },
                  {
                    key: "totalPct",
                    header: "Total GBP %",
                    numeric: true,
                    sortValue: (r) => r.totalGbpReturnPct,
                    render: (r) => <span className={(r.totalGbpReturnPct ?? 0) > 0 ? "rs-up" : (r.totalGbpReturnPct ?? 0) < 0 ? "rs-down" : "rs-muted"}>{formatPct(r.totalGbpReturnPct, 2, true)}</span>,
                  },
                  {
                    key: "upnl",
                    header: "Unreal. (£)",
                    numeric: true,
                    sortValue: (r) => r.unrealizedPnlBase,
                    render: (r) => <span className={r.unrealizedPnlBase > 0 ? "rs-up" : r.unrealizedPnlBase < 0 ? "rs-down" : "rs-muted"}>{formatMoney(r.unrealizedPnlBase, data.baseCurrency)}</span>,
                  },
                  {
                    key: "rpnl",
                    header: "Real. (£)",
                    numeric: true,
                    sortValue: (r) => r.realisedPnlGbp,
                    render: (r) => <span className={r.realisedPnlGbp > 0 ? "rs-up" : r.realisedPnlGbp < 0 ? "rs-down" : "rs-muted"}>{formatMoney(r.realisedPnlGbp, data.baseCurrency)}</span>,
                  },
                ]}
                rows={visibleSnapshots}
                rowKey={(r) => r.securityId}
                initialSort={{ key: "wt", dir: "desc" }}
                exportCsv="attr-fx-attribution"
              />
            )}
          </div>

          <div className="rs-card">
            <h3 className="rs-card__title">Monthly Returns Matrix (%)</h3>
            {monthlyRows.length === 0 ? (
              <EmptyState>No monthly return data available.</EmptyState>
            ) : (
              <DataTable
                label="Monthly returns matrix"
                columns={monthlyCols}
                rows={monthlyRows}
                rowKey={(r) => String(r.year)}
                initialSort={{ key: "year", dir: "desc" }}
                exportCsv="attr-monthly-returns"
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
