import { useEffect, useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  EmptyState,
  LoadingRows,
  useSetSubpage,
  useWindowStatus,
  XyChart,
  type Column,
} from "@shared/ui";
import { fetchShortInterest, isLikelyUsSymbol } from "../ownData";
import { fmtPctPoints, fmtShares, shortInterestChangePct } from "../ownMath";
import type { ShortInterestRow } from "../types";

function parseSettlementTs(raw: string): number {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw.trim());
  if (m) return Date.parse(`${m[3]}-${m[1]}-${m[2]}T00:00:00Z`);
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function fmtShortDate(ts: number): string {
  if (!Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const mon = d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" });
  const yy = String(d.getUTCFullYear()).slice(2);
  return `${mon} ${yy}`;
}

export default function ShortInterest({ ticker }: FeaturePageProps) {
  const setSubpage = useSetSubpage();
  const symbol = ticker?.trim().toUpperCase() ?? "";

  const [rows, setRows] = useState<ShortInterestRow[]>([]);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!symbol) {
      setRows([]);
      setSourceError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setSourceError(null);
    void fetchShortInterest(symbol).then((res) => {
      if (!cancelled) {
        setRows(res.rows);
        setSourceError(res.sourceError);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [symbol]);

  const latest = rows[0] ?? null;
  const prior = rows[1] ?? null;
  const changePct = useMemo(() => shortInterestChangePct(rows), [rows]);

  const chartSeries = useMemo(() => {
    const pts = rows
      .map((r, i) => {
        const ts = parseSettlementTs(r.settlementDate);
        return r.interest !== null
          ? { x: Number.isFinite(ts) ? ts : rows.length - i, y: r.interest, label: r.settlementDate }
          : null;
      })
      .filter((p): p is { x: number; y: number; label: string } => p !== null)
      .sort((a, b) => a.x - b.x);
    return pts;
  }, [rows]);

  useWindowStatus({
    source: symbol ? "Nasdaq short interest" : "Short interest",
    rows: rows.length,
    updatedAt: latest?.settlementDate ?? null,
    stale: false,
  });

  const cols: Column<ShortInterestRow>[] = [
    {
      key: "date",
      header: "Settlement Date",
      sortValue: (r) => {
        const ts = parseSettlementTs(r.settlementDate);
        return Number.isFinite(ts) ? ts : r.settlementDate;
      },
      render: (r) => r.settlementDate,
    },
    {
      key: "interest",
      header: "Short Interest",
      numeric: true,
      sortValue: (r) => r.interest,
      render: (r) => fmtShares(r.interest),
    },
    {
      key: "adv",
      header: "Avg Daily Vol",
      numeric: true,
      sortValue: (r) => r.avgDailyShareVolume,
      render: (r) => fmtShares(r.avgDailyShareVolume),
    },
    {
      key: "dtc",
      header: "Days to Cover",
      numeric: true,
      sortValue: (r) => r.daysToCover,
      render: (r) => (r.daysToCover !== null ? r.daysToCover.toFixed(2) : "n/a"),
    },
  ];

  const nonUs = symbol !== "" && !isLikelyUsSymbol(symbol);

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Short Interest{symbol ? ` — ${symbol}` : ""}</h2>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Institutions</Button>
          <Button onClick={() => setSubpage("CAP")}>Capital Allocation</Button>
        </div>
      </div>

      {!symbol ? (
        <EmptyState>
          Run <code>OWN NVDA SHORT</code> to inspect short-interest history and days to cover.
        </EmptyState>
      ) : loading ? (
        <LoadingRows rows={6} />
      ) : nonUs ? (
        <EmptyState>
          Nasdaq short-interest data is US-only. {symbol} appears to be a non-US listing.
        </EmptyState>
      ) : rows.length === 0 ? (
        <EmptyState>{sourceError ?? `No short-interest data returned for ${symbol}.`}</EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Latest SI</span>
              <span className="rs-cell__value">{fmtShares(latest?.interest ?? null)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Prior SI</span>
              <span className="rs-cell__value">{fmtShares(prior?.interest ?? null)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Period Chg</span>
              <span
                className={`rs-cell__value ${changePct === null ? "rs-muted" : changePct > 0 ? "rs-down" : changePct < 0 ? "rs-up" : ""}`}
              >
                {fmtPctPoints(changePct, true)}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Days to Cover</span>
              <span className="rs-cell__value">
                {latest?.daysToCover !== null && latest?.daysToCover !== undefined
                  ? latest.daysToCover.toFixed(2)
                  : "n/a"}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Avg Daily Vol</span>
              <span className="rs-cell__value">{fmtShares(latest?.avgDailyShareVolume ?? null)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Settlement</span>
              <span className="rs-cell__value">{latest?.settlementDate ?? "n/a"}</span>
            </div>
          </div>

          {chartSeries.length >= 2 && (
            <div className="rs-card">
              <h3 className="rs-card__title">Short Interest Trend</h3>
              <XyChart
                series={[{ label: `${symbol} Short Interest`, points: chartSeries, tone: "primary", dots: true }]}
                xFormat={fmtShortDate}
                yFormat={(y) => fmtShares(y)}
                ariaLabel={`${symbol} short interest trend`}
              />
            </div>
          )}

          <DataTable
            label={`Short interest history for ${symbol}`}
            columns={cols}
            rows={rows}
            rowKey={(r) => r.settlementDate}
            exportCsv={`own-${symbol.toLowerCase()}-short-interest`}
          />
        </>
      )}
    </div>
  );
}
