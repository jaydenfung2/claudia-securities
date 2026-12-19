import {
  Button,
  DataTable,
  EmptyState,
  PriceChart,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { MODE_LABELS, type BacktestStats, type MonthlyReturnRow } from "../types";
import { fmtNum, fmtPct, useBtstState } from "../useBtstData";

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface SplitComparisonRow {
  segment: string;
  stats: BacktestStats;
}

export default function Stats() {
  const setSubpage = useSetSubpage();
  const { config, result, lastRunAt } = useBtstState();

  useWindowStatus({
    source: result ? `BTST Stats · ${MODE_LABELS[config.mode]}` : "BTST Stats",
    rows: result?.monthlyReturns.length ?? 0,
    updatedAt: lastRunAt,
    stale: false,
  });

  if (!result || result.equityCurve.length < 2) {
    return (
      <div className="page">
        <div className="rs-head">
          <h2 className="rs-head__title">Backtest Statistics</h2>
          <Button primary onClick={() => setSubpage("")}>Go to Run</Button>
        </div>
        <EmptyState>No backtest results yet. Run a backtest first to view drawdown, monthly returns and IS/OOS splits.</EmptyState>
      </div>
    );
  }

  const monthCols: Column<MonthlyReturnRow>[] = [
    { key: "year", header: "Year", sortValue: (r) => r.year, render: (r) => <strong>{r.year}</strong> },
    ...MONTH_NAMES.map(
      (label, i): Column<MonthlyReturnRow> => ({
        key: `m${i}`,
        header: label,
        numeric: true,
        csvValue: (r) => (r.months[i] !== null && r.months[i] !== undefined ? Number(r.months[i]!.toFixed(2)) : ""),
        render: (r) => {
          const v = r.months[i];
          if (v === null || v === undefined) return <span className="rs-muted">—</span>;
          return <span className={v >= 0 ? "rs-up" : "rs-down"}>{v.toFixed(1)}%</span>;
        },
      }),
    ),
    {
      key: "ytd",
      header: "YTD",
      numeric: true,
      sortValue: (r) => r.ytd,
      csvValue: (r) => (r.ytd !== null ? Number(r.ytd.toFixed(2)) : ""),
      render: (r) =>
        r.ytd === null ? (
          <span className="rs-muted">—</span>
        ) : (
          <strong className={r.ytd >= 0 ? "rs-up" : "rs-down"}>{r.ytd.toFixed(1)}%</strong>
        ),
    },
  ];

  const splitRows: SplitComparisonRow[] = [
    { segment: "Full Sample", stats: result.stats },
    { segment: "In-Sample (70%)", stats: result.inSample },
    { segment: "Out-of-Sample (30%)", stats: result.outOfSample },
    { segment: `Benchmark (${config.benchmark})`, stats: result.benchmarkStats },
  ];

  const splitCols: Column<SplitComparisonRow>[] = [
    { key: "seg", header: "Segment", render: (r) => <strong>{r.segment}</strong> },
    { key: "range", header: "Window", render: (r) => `${r.stats.startDate} → ${r.stats.endDate}` },
    { key: "days", header: "Days", numeric: true, csvValue: (r) => r.stats.numDays, render: (r) => r.stats.numDays },
    {
      key: "tot",
      header: "Total %",
      numeric: true,
      csvValue: (r) => Number(r.stats.totalReturnPct.toFixed(2)),
      render: (r) => <span className={r.stats.totalReturnPct >= 0 ? "rs-up" : "rs-down"}>{fmtPct(r.stats.totalReturnPct)}</span>,
    },
    {
      key: "cagr",
      header: "CAGR %",
      numeric: true,
      csvValue: (r) => Number(r.stats.cagrPct.toFixed(2)),
      render: (r) => <span className={r.stats.cagrPct >= 0 ? "rs-up" : "rs-down"}>{fmtPct(r.stats.cagrPct)}</span>,
    },
    {
      key: "vol",
      header: "Vol %",
      numeric: true,
      csvValue: (r) => Number(r.stats.annualizedVolPct.toFixed(2)),
      render: (r) => `${r.stats.annualizedVolPct.toFixed(2)}%`,
    },
    { key: "sharpe", header: "Sharpe", numeric: true, csvValue: (r) => Number(r.stats.sharpe.toFixed(2)), render: (r) => fmtNum(r.stats.sharpe) },
    { key: "sortino", header: "Sortino", numeric: true, csvValue: (r) => Number(r.stats.sortino.toFixed(2)), render: (r) => fmtNum(r.stats.sortino) },
    { key: "calmar", header: "Calmar", numeric: true, csvValue: (r) => Number(r.stats.calmar.toFixed(2)), render: (r) => fmtNum(r.stats.calmar) },
    {
      key: "mdd",
      header: "Max DD %",
      numeric: true,
      csvValue: (r) => Number(r.stats.maxDrawdownPct.toFixed(2)),
      render: (r) => <span className="rs-down">{fmtPct(r.stats.maxDrawdownPct)}</span>,
    },
    {
      key: "turn",
      header: "Turnover %/yr",
      numeric: true,
      csvValue: (r) => Number(r.stats.annualizedTurnoverPct.toFixed(1)),
      render: (r) => `${r.stats.annualizedTurnoverPct.toFixed(1)}%`,
    },
    {
      key: "win",
      header: "Win %",
      numeric: true,
      csvValue: (r) => Number(r.stats.winRatePct.toFixed(1)),
      render: (r) => `${r.stats.winRatePct.toFixed(1)}%`,
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Backtest Statistics — {MODE_LABELS[config.mode]}</h2>
          <span className="rs-head__sub">Drawdown profile, calendar monthly returns and 70/30 IS vs OOS breakdown</span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Back to Run</Button>
          <Button onClick={() => setSubpage("SAVED")}>Saved Strategies</Button>
        </div>
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">Drawdown Curve (%)</h3>
        <PriceChart
          series={[{ label: "Drawdown %", points: result.drawdownCurve, tone: "primary" }]}
          horizontalLines={[{ value: 0, label: "High-water", tone: "muted" }]}
          height={220}
          valueFormat={(v) => `${v.toFixed(1)}%`}
          ariaLabel="Strategy drawdown curve percentage"
        />
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">In-Sample vs Out-of-Sample Comparison (70 / 30 Split)</h3>
        <DataTable
          label="In-sample versus out-of-sample statistics"
          columns={splitCols}
          rows={splitRows}
          rowKey={(r) => r.segment}
          exportCsv="btst-is-oos"
        />
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">Monthly Returns (%)</h3>
        <DataTable
          label="Monthly returns grid"
          columns={monthCols}
          rows={result.monthlyReturns}
          rowKey={(r) => String(r.year)}
          exportCsv="btst-monthly-returns"
        />
      </div>
    </div>
  );
}
