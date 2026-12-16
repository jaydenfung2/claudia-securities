import { useEffect, useMemo, useState } from "react";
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
} from "@shared/ui";
import { fetchTreasuryCurve, TENORS, type YieldCurveDay } from "../macroData";

interface TenorRow {
  label: string;
  years: number;
  latest: number | null;
  prev1m: number | null;
  diffBps: number | null;
}

export default function Yields() {
  const setSubpage = useSetSubpage();
  const [days, setDays] = useState<YieldCurveDay[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchTreasuryCurve().then(
      (rows) => {
        if (!cancelled) {
          setDays(rows);
          setLoading(false);
        }
      },
      (e) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "Could not load US Treasury yields.");
          setLoading(false);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const latest = days?.[0];
  const prev1m = days?.[Math.min(21, Math.max(0, (days?.length ?? 1) - 1))];

  const rows: TenorRow[] = useMemo(() => {
    if (!latest) return [];
    return TENORS.map((t) => {
      const l = latest.rates[t.label] ?? null;
      const p = prev1m?.rates[t.label] ?? null;
      const diffBps = l !== null && p !== null ? Math.round((l - p) * 100) : null;
      return { label: t.label, years: t.years, latest: l, prev1m: p, diffBps };
    });
  }, [latest, prev1m]);

  useWindowStatus({
    source: latest ? `US Treasury Yield Curve (${formatDay(latest.date)})` : "US Treasury Yield Curve",
    rows: rows.length,
    updatedAt: latest ? `${latest.date}T00:00:00Z` : null,
    stale: false,
  });

  if (loading && !days) return <LoadingRows rows={8} />;
  if (error && !days) return <ErrorState message="Could not load US Treasury yield curve." details={error} />;
  if (!latest) return <EmptyState>No Treasury yield curve data returned.</EmptyState>;

  const cols: Column<TenorRow>[] = [
    { key: "t", header: "Tenor", render: (r) => <strong>{r.label}</strong> },
    { key: "l", header: formatDay(latest.date), numeric: true, render: (r) => (r.latest !== null ? `${r.latest.toFixed(2)}%` : "—") },
    { key: "p", header: prev1m ? formatDay(prev1m.date) : "1M Ago", numeric: true, render: (r) => (r.prev1m !== null ? `${r.prev1m.toFixed(2)}%` : "—") },
    {
      key: "d",
      header: "1M Shift (bps)",
      numeric: true,
      render: (r) =>
        r.diffBps === null ? (
          "—"
        ) : (
          <span className={r.diffBps > 0 ? "rs-down" : r.diffBps < 0 ? "rs-up" : ""}>
            {r.diffBps > 0 ? `+${r.diffBps}` : String(r.diffBps)} bps
          </span>
        ),
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">US Treasury Yield Curve</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Overview</Button>
          <Button onClick={() => setSubpage("FX")}>FX Rates</Button>
        </div>
      </div>

      <XyChart
        series={[
          {
            label: `Latest (${formatDay(latest.date)})`,
            tone: "primary",
            dots: true,
            points: rows.filter((r) => r.latest !== null).map((r) => ({ x: r.years, y: r.latest as number, label: r.label })),
          },
          {
            label: prev1m ? `1M Ago (${formatDay(prev1m.date)})` : "1M Ago",
            tone: "muted",
            dashed: true,
            points: rows.filter((r) => r.prev1m !== null).map((r) => ({ x: r.years, y: r.prev1m as number, label: r.label })),
          },
        ]}
        xTicks={[
          { x: 0.25, label: "3M" },
          { x: 2, label: "2Y" },
          { x: 5, label: "5Y" },
          { x: 10, label: "10Y" },
          { x: 20, label: "20Y" },
          { x: 30, label: "30Y" },
        ]}
        yFormat={(y) => `${y.toFixed(2)}%`}
        ariaLabel="US Treasury yield curve comparison"
      />

      <DataTable label="US Treasury yields by tenor" columns={cols} rows={rows} rowKey={(r) => r.label} />
    </div>
  );
}
