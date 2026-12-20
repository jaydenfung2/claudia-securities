import { useCallback, useEffect, useMemo, useState } from "react";
import { useApi, usePortfolio, type Position } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDate } from "@shared/format";
import { mean } from "@shared/math/linalg";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  useSetActiveTicker,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { fetchBookSymbolVol, isUsEquity, type BookVolRow } from "../volData";
import "../vol.css";

const MAX_SYMBOLS = 25;

function fmtPct(v: number | null | undefined, digits = 1, signed = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const pct = v * 100;
  const text = `${Math.abs(pct).toFixed(digits)}%`;
  if (pct < 0) return `−${text}`;
  return signed && pct > 0 ? `+${text}` : text;
}

function fmtPrice(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return v.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function BookVol({ ticker }: FeaturePageProps) {
  const setActiveTicker = useSetActiveTicker();
  const setSubpage = useSetSubpage();
  const port = usePortfolio();

  const posPath = port.portfolio
    ? `/api/portfolio/${encodeURIComponent(port.portfolio.portfolioId)}/positions`
    : null;
  const posRes = useApi<Position[]>(posPath);

  const targetSymbols = useMemo(() => {
    const active = (posRes.data ?? []).filter((p) => {
      const q = Number(p.quantity);
      return Number.isFinite(q) && q !== 0;
    });
    const seen = new Set<string>();
    const list: Array<{ symbol: string; name: string; exchange: string }> = [];
    for (const p of active) {
      const sym = p.symbol.trim().toUpperCase();
      if (!sym || seen.has(sym)) continue;
      if (!isUsEquity(sym, p.exchange)) continue;
      seen.add(sym);
      list.push({ symbol: sym, name: p.name, exchange: p.exchange });
      if (list.length >= MAX_SYMBOLS) break;
    }
    if (ticker) {
      const tSym = ticker.trim().toUpperCase();
      if (tSym && !seen.has(tSym) && isUsEquity(tSym)) {
        list.unshift({ symbol: tSym, name: `${tSym} (active ticker)`, exchange: "XNAS" });
      }
    }
    return list;
  }, [posRes.data, ticker]);

  const symbolKey = useMemo(
    () => targetSymbols.map((s) => `${s.symbol}:${s.exchange}`).join("|"),
    [targetSymbols],
  );

  const [rows, setRows] = useState<BookVolRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);

  const loadVols = useCallback(() => {
    if (targetSymbols.length === 0) {
      setRows([]);
      setLoading(false);
      return () => undefined;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all(
      targetSymbols.map((s) => fetchBookSymbolVol(s.symbol, s.name, s.exchange)),
    )
      .then((res) => {
        if (cancelled) return;
        setRows(res);
        setUpdatedAt(new Date().toISOString());
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Failed to load book volatility data.");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [symbolKey]);

  useEffect(() => loadVols(), [loadVols]);

  const kpis = useMemo(() => {
    const ivs = rows.map((r) => r.atmIv).filter((v): v is number => v !== null);
    const rv20s = rows.map((r) => r.rv.rv20).filter((v): v is number => v !== null);
    const vrps = rows.map((r) => r.vrp20).filter((v): v is number => v !== null);
    const richCount = vrps.filter((v) => v > 0.05).length;
    const earningsCount = rows.filter((r) => r.nextEarningsIso !== null).length;
    const cboeCount = rows.filter((r) => r.cboeAvailable).length;
    return {
      count: rows.length,
      cboeCount,
      avgIv: ivs.length > 0 ? mean(ivs) : null,
      avgRv20: rv20s.length > 0 ? mean(rv20s) : null,
      avgVrp: vrps.length > 0 ? mean(vrps) : null,
      richCount,
      earningsCount,
    };
  }, [rows]);

  const columns: Column<BookVolRow>[] = useMemo(
    () => [
      {
        key: "symbol",
        header: "Symbol",
        render: (r) => (
          <button type="button" className="rs-link" onClick={() => setActiveTicker(r.symbol)}>
            <strong>{r.symbol}</strong>
          </button>
        ),
        sortValue: (r) => r.symbol,
      },
      {
        key: "spot",
        header: "Spot",
        numeric: true,
        render: (r) => fmtPrice(r.spot),
        sortValue: (r) => r.spot,
      },
      {
        key: "atmIv",
        header: "ATM IV",
        numeric: true,
        render: (r) => (r.atmIv !== null ? fmtPct(r.atmIv) : <span className="rs-muted">N/A</span>),
        sortValue: (r) => r.atmIv,
      },
      {
        key: "rv20",
        header: "RV 20D",
        numeric: true,
        render: (r) => fmtPct(r.rv.rv20),
        sortValue: (r) => r.rv.rv20,
      },
      {
        key: "rv60",
        header: "RV 60D",
        numeric: true,
        render: (r) => fmtPct(r.rv.rv60),
        sortValue: (r) => r.rv.rv60,
      },
      {
        key: "vrp20",
        header: "VRP 20D",
        numeric: true,
        render: (r) => (
          <span className={r.vrp20 === null ? "rs-muted" : r.vrp20 > 0.05 ? "rs-down" : r.vrp20 < -0.05 ? "rs-up" : ""}>
            {fmtPct(r.vrp20, 1, true)}
          </span>
        ),
        sortValue: (r) => r.vrp20,
      },
      {
        key: "expiry",
        header: "Expiry",
        render: (r) => (r.expiry ? `${formatDate(`${r.expiry}T12:00:00Z`)} (${r.dte ?? 0}d)` : "—"),
        sortValue: (r) => r.expiry,
      },
      {
        key: "impliedMove",
        header: "Straddle Move",
        numeric: true,
        render: (r) => (r.impliedMove !== null ? `±${fmtPct(r.impliedMove)}` : "—"),
        sortValue: (r) => r.impliedMove,
      },
      {
        key: "histEarningsMove",
        header: "Hist Earn Move",
        numeric: true,
        render: (r) =>
          r.histEarningsMove !== null ? `±${fmtPct(r.histEarningsMove)} (${r.histEarningsCount})` : "—",
        sortValue: (r) => r.histEarningsMove,
      },
      {
        key: "nextEarningsIso",
        header: "Next Earnings",
        render: (r) => (r.nextEarningsIso ? formatDate(r.nextEarningsIso) : "—"),
        sortValue: (r) => r.nextEarningsIso,
      },
    ],
    [setActiveTicker],
  );

  useWindowStatus({
    source: `Cboe delayed options + Yahoo Finance (${kpis.cboeCount}/${kpis.count} chains)`,
    rows: rows.length,
    updatedAt,
    stale: false,
  });

  const isLoadingInitial = port.loading || (posRes.loading && !posRes.data) || (loading && rows.length === 0);
  if (isLoadingInitial) return <LoadingRows rows={6} />;
  if (port.error || posRes.error || error) {
    return (
      <ErrorState
        message={port.error?.message ?? posRes.error?.message ?? error ?? "Failed to load book volatility."}
        onRetry={() => {
          posRes.reload();
          loadVols();
        }}
      />
    );
  }
  if (targetSymbols.length === 0) {
    return (
      <EmptyState>
        No held US equities found in the active portfolio. Book a US equity trade with{" "}
        <strong>TRADE</strong> or open with a ticker like <strong>VOL AAPL BOOK</strong>.
      </EmptyState>
    );
  }

  return (
    <div>
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Portfolio Implied vs Realised Volatility</h2>
          <span className="rs-head__sub">
            Cboe delayed ATM IV &amp; straddle implied move vs Yahoo Finance 20D/60D realised vol and earnings moves.
          </span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>← Regime</Button>
          <Button onClick={loadVols} disabled={loading}>
            {loading ? "Loading..." : "Refresh"}
          </Button>
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">US Holdings</span>
          <span className="rs-cell__value">{kpis.count}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Cboe Chains</span>
          <span className="rs-cell__value">
            {kpis.cboeCount} / {kpis.count}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Avg ATM IV</span>
          <span className="rs-cell__value">{fmtPct(kpis.avgIv)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Avg RV 20D</span>
          <span className="rs-cell__value">{fmtPct(kpis.avgRv20)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Avg VRP (20D)</span>
          <span className={`rs-cell__value ${kpis.avgVrp !== null && kpis.avgVrp > 0 ? "rs-down" : "rs-up"}`}>
            {fmtPct(kpis.avgVrp, 1, true)}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Rich IV (&gt;+5pp)</span>
          <span className="rs-cell__value">{kpis.richCount}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Earnings Tracked</span>
          <span className="rs-cell__value">{kpis.earningsCount}</span>
        </div>
      </div>

      {kpis.count > 0 && kpis.cboeCount === 0 && (
        <p className="rs-note">
          Cboe delayed options chains were unavailable for these symbols; displaying realised volatility and historical earnings moves only.
        </p>
      )}

      <div className="rs-card">
        <DataTable
          label="Book implied vs realised volatility"
          columns={columns}
          rows={rows}
          rowKey={(r) => r.symbol}
          initialSort={{ key: "vrp20", dir: "desc" }}
          filterable
          exportCsv="book-vol"
        />
      </div>
    </div>
  );
}
