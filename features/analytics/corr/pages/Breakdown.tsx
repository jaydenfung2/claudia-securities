import { useCallback, useMemo, useState } from "react";
import { formatDay } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  useSetSubpage,
  useWindowStatus,
  XyChart,
  type Column,
  type XySeries,
} from "@shared/ui";
import { useCorrUniverse } from "../corrData";
import {
  alignReturnSeries,
  averagePairwiseCorrelation,
  detectCorrelationBreaks,
  rollingAvgPairwiseCorrelation,
  type CorrelationBreakRow,
} from "../corrMath";
import "../corr.css";

const SPIKE_THRESHOLD = 0.3;
const LOOKBACK_OPTIONS = [
  { key: "3M", days: 63 },
  { key: "6M", days: 126 },
  { key: "1Y", days: 252 },
  { key: "2Y", days: 504 },
] as const;
type LookbackKey = (typeof LOOKBACK_OPTIONS)[number]["key"];

function fmtCorr(v: number | null | undefined, signed = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const rounded = Math.abs(v) < 0.0005 ? 0 : v;
  const text = Math.abs(rounded).toFixed(3);
  if (rounded < 0) return `−${text}`;
  return signed && rounded > 0 ? `+${text}` : text;
}

export default function Breakdown() {
  const setSubpage = useSetSubpage();
  const [spikesOnly, setSpikesOnly] = useState(false);
  const [includeAnchors, setIncludeAnchors] = useState(true);
  const [lookbackKey, setLookbackKey] = useState<LookbackKey>("1Y");
  const lookbackDays = LOOKBACK_OPTIONS.find((o) => o.key === lookbackKey)?.days ?? 252;

  const data = useCorrUniverse(includeAnchors);

  const analysis = useMemo(() => {
    const aligned = alignReturnSeries(data.seriesBySymbol, lookbackDays, 20);
    if (aligned.symbols.length < 2 || aligned.dates.length < 30) {
      return null;
    }
    const detected = detectCorrelationBreaks(
      aligned.symbols,
      aligned.returns,
      30,
      lookbackDays,
      SPIKE_THRESHOLD,
    );
    const avg30 = averagePairwiseCorrelation(detected.shortCorr);
    const avg252 = averagePairwiseCorrelation(detected.longCorr);
    const trend30 = rollingAvgPairwiseCorrelation(aligned.dates, aligned.returns, 30);
    const trend60 =
      aligned.dates.length >= 60
        ? rollingAvgPairwiseCorrelation(aligned.dates, aligned.returns, 60)
        : [];
    const spikeCount = detected.rows.filter((r) => r.isSpike).length;
    return {
      symbols: aligned.symbols,
      dates: aligned.dates,
      rows: detected.rows,
      spikeCount,
      largest: detected.rows[0] ?? null,
      avg30,
      avg252,
      trend30,
      trend60,
    };
  }, [data.seriesBySymbol, lookbackDays]);

  const trendDates = useMemo(
    () => (analysis ? analysis.trend30.map((p) => p.date) : []),
    [analysis],
  );

  const xTicks = useMemo(() => {
    const n = trendDates.length;
    if (n === 0) return [];
    const step = Math.max(1, Math.floor((n - 1) / 4));
    const ticks: { x: number; label: string }[] = [];
    for (let i = 0; i < n; i += step) {
      ticks.push({ x: i, label: formatDay(trendDates[i]!) });
    }
    if (ticks.at(-1)?.x !== n - 1) {
      ticks.push({ x: n - 1, label: formatDay(trendDates[n - 1]!) });
    }
    return ticks;
  }, [trendDates]);

  const xFormat = useCallback(
    (x: number) => {
      const idx = Math.max(0, Math.min(trendDates.length - 1, Math.round(x)));
      const d = trendDates[idx];
      return d ? formatDay(d) : String(idx);
    },
    [trendDates],
  );

  const chartSeries: XySeries[] = useMemo(() => {
    if (!analysis || analysis.trend30.length === 0) return [];
    const lastIdx = analysis.trend30.length - 1;
    const out: XySeries[] = [
      {
        label: "30D Avg Pairwise r",
        tone: "primary",
        points: analysis.trend30.map((pt, i) => ({
          x: i,
          y: pt.avgCorr,
          label: formatDay(pt.date),
        })),
      },
      {
        label: `${lookbackDays}D Baseline`,
        tone: "muted",
        dashed: true,
        points: [
          { x: 0, y: analysis.avg252 },
          { x: lastIdx, y: analysis.avg252 },
        ],
      },
    ];
    if (analysis.trend60.length > 0) {
      const dateIndex = new Map<string, number>();
      analysis.trend30.forEach((p, idx) => dateIndex.set(p.date, idx));
      out.push({
        label: "60D Avg Pairwise r",
        tone: "secondary",
        points: analysis.trend60.flatMap((pt) => {
          const x = dateIndex.get(pt.date);
          return x !== undefined ? [{ x, y: pt.avgCorr, label: formatDay(pt.date) }] : [];
        }),
      });
    }
    return out;
  }, [analysis, lookbackDays]);

  const columns: Column<CorrelationBreakRow>[] = useMemo(
    () => [
      {
        key: "pair",
        header: "Pair",
        render: (r) => (
          <strong>
            {r.assetA} / {r.assetB}
          </strong>
        ),
        sortValue: (r) => `${r.assetA}/${r.assetB}`,
      },
      {
        key: "corr30d",
        header: "30D Corr",
        numeric: true,
        render: (r) => fmtCorr(r.corr30d),
        sortValue: (r) => r.corr30d,
      },
      {
        key: "corr252d",
        header: "252D Corr",
        numeric: true,
        render: (r) => fmtCorr(r.corr252d),
        sortValue: (r) => r.corr252d,
      },
      {
        key: "delta",
        header: "Δr (30D−252D)",
        numeric: true,
        render: (r) => (
          <span
            className={
              !r.isSpike ? "rs-muted" : r.delta > 0 ? "rs-down" : "rs-up"
            }
          >
            {fmtCorr(r.delta, true)}
          </span>
        ),
        sortValue: (r) => r.delta,
      },
      {
        key: "absDelta",
        header: "|Δr|",
        numeric: true,
        render: (r) => fmtCorr(r.absDelta),
        sortValue: (r) => r.absDelta,
      },
      {
        key: "status",
        header: "Regime Flag",
        render: (r) => {
          if (!r.isSpike) return <span className="rs-tag">Stable</span>;
          return r.direction === "converging" ? (
            <span className="rs-tag rs-tag--down">SPIKE UP</span>
          ) : (
            <span className="rs-tag rs-tag--up">SPIKE DOWN</span>
          );
        },
        sortValue: (r) => (r.isSpike ? r.absDelta : -1),
      },
    ],
    [],
  );

  const visibleRows = useMemo(() => {
    if (!analysis) return [];
    return spikesOnly ? analysis.rows.filter((r) => r.isSpike) : analysis.rows;
  }, [analysis, spikesOnly]);

  useWindowStatus({
    source: analysis
      ? `Rolling 30D vs 252D (${analysis.symbols.length} assets · ${analysis.spikeCount} breaks)`
      : "Yahoo Finance",
    rows: visibleRows.length,
    updatedAt: data.fetchedAt,
    stale: false,
  });

  if (data.loading && data.loadedSymbols.length === 0) return <LoadingRows rows={8} />;
  if (data.error && data.loadedSymbols.length === 0) {
    return <ErrorState message={data.error} onRetry={data.reload} />;
  }
  if (!analysis) {
    return (
      <EmptyState>
        Need at least 2 assets with 30+ aligned daily return sessions to detect correlation breakdowns.
      </EmptyState>
    );
  }

  const regimeDelta = analysis.avg30 - analysis.avg252;

  return (
    <div>
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Correlation Breakdown &amp; Regime Spikes</h2>
          <span className="rs-head__sub">
            Rolling 30D vs 252D correlation delta. Pairs with |Δr| ≥ {SPIKE_THRESHOLD.toFixed(2)} are flagged.
          </span>
        </div>
        <div className="rs-actions">
          <Button
            className={includeAnchors ? "rs-on" : undefined}
            onClick={() => setIncludeAnchors((v) => !v)}
          >
            Macro Anchors
          </Button>
          <Button
            className={spikesOnly ? "rs-on" : undefined}
            onClick={() => setSpikesOnly((v) => !v)}
          >
            Spikes Only ({analysis.spikeCount})
          </Button>
          <Button onClick={() => setSubpage("")}>Matrix</Button>
          <Button onClick={() => setSubpage("PCA")}>PCA</Button>
          <Button onClick={data.reload}>Refresh</Button>
        </div>
      </div>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Correlation lookback period">
          <span className="rs-group__label">Period</span>
          {LOOKBACK_OPTIONS.map((o) => (
            <Button key={o.key} className={lookbackKey === o.key ? "rs-on" : ""} onClick={() => setLookbackKey(o.key)}>
              {o.key}
            </Button>
          ))}
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Total Pairs</span>
          <span className="rs-cell__value">{analysis.rows.length}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Flagged Spikes</span>
          <span className={`rs-cell__value ${analysis.spikeCount > 0 ? "rs-down" : "rs-up"}`}>
            {analysis.spikeCount}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Largest |Δr|</span>
          <span className="rs-cell__value">
            {analysis.largest ? (
              <>
                {fmtCorr(analysis.largest.absDelta)}{" "}
                <span className="rs-muted">
                  ({analysis.largest.assetA}/{analysis.largest.assetB})
                </span>
              </>
            ) : (
              "—"
            )}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">30D Avg r</span>
          <span className="rs-cell__value">{fmtCorr(analysis.avg30)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">{lookbackDays}D Avg r</span>
          <span className="rs-cell__value">{fmtCorr(analysis.avg252)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Regime Shift</span>
          <span className={`rs-cell__value ${regimeDelta > 0.05 ? "rs-down" : regimeDelta < -0.05 ? "rs-up" : ""}`}>
            {fmtCorr(regimeDelta, true)}
          </span>
        </div>
      </div>

      <div className="rs-card">
        <div className="corr-chart-meta">
          <strong>Average Pairwise Correlation Trend</strong>
          <span>30D / 60D rolling vs {lookbackDays}D baseline · Source: Yahoo Finance</span>
        </div>
        <XyChart
          series={chartSeries}
          height={230}
          xTicks={xTicks}
          xFormat={xFormat}
          yFormat={(v) => v.toFixed(2)}
          zeroLine
          ariaLabel="Average pairwise correlation rolling trend"
        />
      </div>

      <div className="rs-card">
        <h3 className="rs-card__title">Pairwise Correlation Shifts (Sorted by |Δr|)</h3>
        {visibleRows.length === 0 ? (
          <EmptyState>
            No asset pairs crossed |Δr| ≥ {SPIKE_THRESHOLD.toFixed(2)}. Click &quot;Spikes Only&quot; to view all pairs.
          </EmptyState>
        ) : (
          <DataTable
            label="Correlation breakdown pairs"
            columns={columns}
            rows={visibleRows}
            rowKey={(r) => `${r.assetA}:${r.assetB}`}
            initialSort={{ key: "absDelta", dir: "desc" }}
            filterable
            exportCsv="corr-breakdown"
          />
        )}
      </div>
    </div>
  );
}
