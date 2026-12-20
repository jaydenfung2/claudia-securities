import { useEffect, useMemo, useState } from "react";
import { api, type HistoryResponse, type Listing } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  useSetActiveTicker,
  useSetSubpage,
  useWindowStatus,
  XyChart,
  type Column,
  type XySeries,
} from "@shared/ui";
import { fetchEarningsForecast, fetchEarningsSurprise } from "../ernData";
import { computeBeatStreak, computePostEarningsDrift, surprisePct } from "../ernMath";
import type { EarningsForecastRow, EarningsSurpriseRow } from "../types";
import { NotesPanel } from "./NotesPanel";

interface SurpriseDisplayRow extends EarningsSurpriseRow {
  computedPct: number | null;
  diff: number | null;
  t1: number | null;
  t5: number | null;
  t20: number | null;
}

function fmtEps(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "n/a";
  return `${v < 0 ? "-" : ""}$${Math.abs(v).toFixed(2)}`;
}

function fmtPctSigned(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "n/a";
  return `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;
}

function toneClass(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "rs-muted";
  if (v > 0) return "rs-up";
  if (v < 0) return "rs-down";
  return "";
}

const EPS_PERIODS = [
  { key: "4Q", n: 4 },
  { key: "8Q", n: 8 },
  { key: "12Q", n: 12 },
  { key: "ALL", n: Infinity },
] as const;
type EpsPeriodKey = (typeof EPS_PERIODS)[number]["key"];

export default function History({ ticker, options }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();
  const symbol = ticker?.trim().toUpperCase() ?? null;

  const [surprises, setSurprises] = useState<EarningsSurpriseRow[]>([]);
  const [forecasts, setForecasts] = useState<EarningsForecastRow[]>([]);
  const [bars, setBars] = useState<{ date: string; close: number }[]>([]);
  const [epsPeriod, setEpsPeriod] = useState<EpsPeriodKey>("ALL");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!symbol) {
      setSurprises([]);
      setForecasts([]);
      setBars([]);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);

    Promise.all([
      fetchEarningsSurprise(symbol),
      fetchEarningsForecast(symbol),
      api
        .get<Listing[]>(`/api/listings/resolve/${encodeURIComponent(symbol)}`)
        .then(async (listings) => {
          const listing = listings[0];
          if (!listing) return [];
          const hist = await api.get<HistoryResponse>(`/api/market/history/${encodeURIComponent(listing.listingId)}`);
          return hist.bars.map((b) => ({ date: b.date, close: b.close }));
        })
        .catch(() => [] as { date: string; close: number }[]),
    ])
      .then(([sRows, fRows, hBars]) => {
        if (cancelled) return;
        setSurprises(sRows);
        setForecasts(fRows);
        setBars(hBars);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Failed to load earnings history.");
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [symbol, reloadTick]);

  const rows: SurpriseDisplayRow[] = useMemo(() => {
    return surprises.map((r) => {
      const computedPct = r.surprisePct ?? surprisePct(r.epsActual, r.epsForecast);
      const diff =
        r.epsActual !== null && r.epsForecast !== null ? r.epsActual - r.epsForecast : null;
      const drift = r.dateReported
        ? computePostEarningsDrift(r.dateReported, bars)
        : { t1: null, t5: null, t20: null };
      return {
        ...r,
        computedPct,
        diff,
        t1: drift.t1,
        t5: drift.t5,
        t20: drift.t20,
      };
    });
  }, [surprises, bars]);

  const streak = useMemo(
    () => computeBeatStreak(rows.map((r) => ({ actual: r.epsActual, estimate: r.epsForecast }))),
    [rows],
  );

  const avgSurprise = useMemo(() => {
    const vals = rows.map((r) => r.computedPct).filter((v): v is number => v !== null && Number.isFinite(v));
    if (vals.length === 0) return null;
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  }, [rows]);

  const avgT5 = useMemo(() => {
    const vals = rows.map((r) => r.t5).filter((v): v is number => v !== null && Number.isFinite(v));
    if (vals.length === 0) return null;
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  }, [rows]);

  const chartRows = useMemo(() => {
    const ordered = [...rows].reverse();
    const limit = EPS_PERIODS.find((p) => p.key === epsPeriod)?.n ?? Infinity;
    return Number.isFinite(limit) ? ordered.slice(-limit) : ordered;
  }, [rows, epsPeriod]);

  const chartSeries: XySeries[] = useMemo(() => {
    const actualPts = chartRows
      .map((r, i) => (r.epsActual !== null ? { x: i, y: r.epsActual, label: r.fiscalQuarter } : null))
      .filter((p): p is { x: number; y: number; label: string } => p !== null);
    const estPts = chartRows
      .map((r, i) => (r.epsForecast !== null ? { x: i, y: r.epsForecast, label: r.fiscalQuarter } : null))
      .filter((p): p is { x: number; y: number; label: string } => p !== null);
    const out: XySeries[] = [];
    if (actualPts.length > 0) out.push({ label: "Actual EPS", points: actualPts, tone: "primary", dots: true });
    if (estPts.length > 0) out.push({ label: "Consensus EPS", points: estPts, tone: "muted", dashed: true, dots: true });
    return out;
  }, [chartRows]);

  const xTicks = useMemo(
    () => chartRows.map((r, i) => ({ x: i, label: r.fiscalQuarter })),
    [chartRows],
  );

  useWindowStatus({
    source: symbol ? "Nasdaq earnings API + price history" : "Shared earnings notes (D1)",
    rows: symbol ? rows.length : null,
    updatedAt: null,
    stale: false,
  });

  const surpriseCols: Column<SurpriseDisplayRow>[] = [
    { key: "qtr", header: "Fiscal Qtr", sortValue: (r) => r.fiscalQuarter, render: (r) => <strong>{r.fiscalQuarter}</strong> },
    { key: "dt", header: "Reported", sortValue: (r) => r.dateReported, render: (r) => r.dateReported ?? "n/a" },
    { key: "est", header: "Consensus", numeric: true, sortValue: (r) => r.epsForecast, render: (r) => fmtEps(r.epsForecast) },
    { key: "act", header: "Actual", numeric: true, sortValue: (r) => r.epsActual, render: (r) => fmtEps(r.epsActual) },
    {
      key: "diff",
      header: "Surprise $",
      numeric: true,
      sortValue: (r) => r.diff,
      render: (r) => <span className={toneClass(r.diff)}>{fmtEps(r.diff)}</span>,
    },
    {
      key: "pct",
      header: "Surprise %",
      numeric: true,
      sortValue: (r) => r.computedPct,
      render: (r) => <span className={toneClass(r.computedPct)}>{fmtPctSigned(r.computedPct)}</span>,
    },
    {
      key: "t1",
      header: "T+1 Drift",
      numeric: true,
      sortValue: (r) => r.t1,
      render: (r) => <span className={toneClass(r.t1)}>{fmtPctSigned(r.t1)}</span>,
    },
    {
      key: "t5",
      header: "T+5 Drift",
      numeric: true,
      sortValue: (r) => r.t5,
      render: (r) => <span className={toneClass(r.t5)}>{fmtPctSigned(r.t5)}</span>,
    },
    {
      key: "t20",
      header: "T+20 Drift",
      numeric: true,
      sortValue: (r) => r.t20,
      render: (r) => <span className={toneClass(r.t20)}>{fmtPctSigned(r.t20)}</span>,
    },
    { key: "ests", header: "# Est", numeric: true, sortValue: (r) => r.numEstimates, render: (r) => r.numEstimates ?? "n/a" },
  ];

  const forecastCols: Column<EarningsForecastRow>[] = [
    { key: "cad", header: "Cadence", sortValue: (r) => r.cadence, render: (r) => r.cadence.toUpperCase() },
    { key: "end", header: "Fiscal End", sortValue: (r) => r.fiscalEnd, render: (r) => <strong>{r.fiscalEnd}</strong> },
    { key: "cons", header: "Consensus", numeric: true, sortValue: (r) => r.consensusEps, render: (r) => fmtEps(r.consensusEps) },
    { key: "low", header: "Low", numeric: true, sortValue: (r) => r.lowEps, render: (r) => fmtEps(r.lowEps) },
    { key: "high", header: "High", numeric: true, sortValue: (r) => r.highEps, render: (r) => fmtEps(r.highEps) },
    { key: "ests", header: "# Est", numeric: true, sortValue: (r) => r.numEstimates, render: (r) => r.numEstimates ?? "n/a" },
    { key: "up", header: "Rev Up", numeric: true, sortValue: (r) => r.numUp, render: (r) => <span className="rs-up">{r.numUp ?? "n/a"}</span> },
    { key: "dn", header: "Rev Down", numeric: true, sortValue: (r) => r.numDown, render: (r) => <span className="rs-down">{r.numDown ?? "n/a"}</span> },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Earnings History{symbol ? ` — ${symbol}` : ""}</h2>
          <span className="rs-head__sub">EPS surprises, consensus revisions, post-earnings drift, and quarter notes.</span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("CAL")}>Calendar</Button>
          <Button onClick={() => setSubpage("QUAL")}>Quality Scorecard</Button>
        </div>
      </div>

      {!symbol ? (
        <>
          <div className="rs-card">
            <div className="rs-controls">
              <span className="rs-group__label">Quick load</span>
              {["NVDA", "AAPL", "MSFT", "AMZN", "META"].map((sym) => (
                <Button key={sym} onClick={() => setActiveTicker(sym)}>
                  {sym}
                </Button>
              ))}
            </div>
            <p className="rs-note">Select a ticker (for example ERN NVDA) to inspect EPS surprise history and drift, or open Calendar.</p>
          </div>
          <NotesPanel symbol={null} defaultPeriod={options["period"] ?? ""} />
        </>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Streak</span>
              <span className={`rs-cell__value ${streak.kind === "beat" ? "rs-up" : streak.kind === "miss" ? "rs-down" : ""}`}>
                {streak.kind === "none" ? "n/a" : `${streak.count} ${streak.kind.toUpperCase()}`}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Avg Surprise</span>
              <span className={`rs-cell__value ${toneClass(avgSurprise)}`}>{fmtPctSigned(avgSurprise)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Avg T+5 Drift</span>
              <span className={`rs-cell__value ${toneClass(avgT5)}`}>{fmtPctSigned(avgT5)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Quarters Loaded</span>
              <span className="rs-cell__value">{rows.length}</span>
            </div>
          </div>

          {loading ? (
            <LoadingRows rows={6} />
          ) : error ? (
            <ErrorState message="Could not load earnings history." details={error} onRetry={() => setReloadTick((n) => n + 1)} />
          ) : rows.length === 0 ? (
            <EmptyState>No Nasdaq earnings surprise data available for {symbol}.</EmptyState>
          ) : (
            <>
              {chartSeries.length > 0 && (
                <div className="rs-card">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
                    <h3 className="rs-card__title" style={{ margin: 0 }}>Actual vs Consensus EPS ({epsPeriod})</h3>
                    <div className="rs-group" role="group" aria-label="EPS chart periods">
                      {EPS_PERIODS.map((p) => (
                        <Button key={p.key} className={epsPeriod === p.key ? "rs-on" : ""} onClick={() => setEpsPeriod(p.key)}>
                          {p.key}
                        </Button>
                      ))}
                    </div>
                  </div>
                  <XyChart
                    series={chartSeries}
                    height={220}
                    xTicks={xTicks}
                    yFormat={(y) => `$${y.toFixed(2)}`}
                    zeroLine
                    ariaLabel={`${symbol} actual versus consensus EPS by quarter (${epsPeriod})`}
                  />
                </div>
              )}

              <DataTable
                label={`${symbol} earnings surprise history`}
                columns={surpriseCols}
                rows={rows}
                rowKey={(r) => `${r.fiscalQuarter}-${r.dateReported ?? ""}`}
                exportCsv={`ern-history-${symbol.toLowerCase()}`}
              />
            </>
          )}

          {forecasts.length > 0 && (
            <div className="rs-card">
              <h3 className="rs-card__title">Consensus EPS Forecasts</h3>
              <DataTable
                label={`${symbol} earnings forecast`}
                columns={forecastCols}
                rows={forecasts}
                rowKey={(r) => `${r.cadence}-${r.fiscalEnd}`}
                exportCsv={`ern-forecast-${symbol.toLowerCase()}`}
              />
            </div>
          )}

          <NotesPanel
            symbol={symbol}
            defaultPeriod={options["period"] ?? rows[0]?.fiscalQuarter ?? ""}
          />
        </>
      )}
    </div>
  );
}
