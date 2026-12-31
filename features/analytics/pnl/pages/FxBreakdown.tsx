import { useMemo } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatMoney, formatPrice, formatTimestamp } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  TickerLink,
  useOpenCommand,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
  type TotalsRow,
} from "@shared/ui";
import { DecompGroupedChart, fmtSignedGbp, WindowSelector } from "../components";
import { parsePnlWindow, type CurrencyPnlRow, type HoldingPnlRow, type PnlWindow } from "../pnlMath";
import { usePnlData } from "../usePnlData";
import "../pnl.css";

export default function FxBreakdown({ ticker, options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const openCommand = useOpenCommand();
  const windowKey = parsePnlWindow(options["window"]);

  const data = usePnlData(windowKey, ticker);
  const decomp = data.decomp;

  useWindowStatus({
    source: `P&L FX Decomposition (${windowKey})`,
    rows: decomp ? decomp.rows.length : null,
    updatedAt: data.updatedAt,
    stale: data.anyStale,
  });

  const onWindowChange = (w: PnlWindow) => setOptions({ window: w });

  const chartData = useMemo(
    () =>
      (decomp?.byCurrency ?? []).map((row) => ({
        label: row.currency,
        local: row.localPnlGbp,
        fx: row.fxPnlGbp,
        cross: row.crossPnlGbp,
        total: row.totalPnlGbp,
      })),
    [decomp],
  );

  const ccyColumns: Column<CurrencyPnlRow>[] = [
    {
      key: "currency",
      header: "Currency",
      sortValue: (r) => r.currency,
      render: (r) => (
        <span className="rs-actions">
          <strong>{r.currency}</strong>
          {r.currency === "GBX" ? <span className="rs-tag">0.01 GBP</span> : null}
        </span>
      ),
    },
    { key: "count", header: "Names", numeric: true, sortValue: (r) => r.count, render: (r) => r.count },
    {
      key: "mv",
      header: "MV (GBP)",
      numeric: true,
      sortValue: (r) => r.marketValueGbp,
      render: (r) => formatMoney(r.marketValueGbp, "GBP"),
    },
    {
      key: "local",
      header: "Local P&L",
      numeric: true,
      sortValue: (r) => r.localPnlGbp,
      render: (r) => fmtSignedGbp(r.localPnlGbp),
    },
    {
      key: "fx",
      header: "FX P&L",
      numeric: true,
      sortValue: (r) => r.fxPnlGbp,
      render: (r) => fmtSignedGbp(r.fxPnlGbp),
    },
    {
      key: "cross",
      header: "Cross Term",
      numeric: true,
      sortValue: (r) => r.crossPnlGbp,
      render: (r) => fmtSignedGbp(r.crossPnlGbp),
    },
    {
      key: "total",
      header: "Total (GBP)",
      numeric: true,
      sortValue: (r) => r.totalPnlGbp,
      render: (r) => fmtSignedGbp(r.totalPnlGbp),
    },
  ];

  const holdingColumns: Column<HoldingPnlRow>[] = [
    {
      key: "symbol",
      header: "Ticker",
      sortValue: (r) => r.symbol,
      render: (r) => <TickerLink symbol={r.symbol} />,
    },
    { key: "currency", header: "CCY", sortValue: (r) => r.currency, render: (r) => r.currency },
    {
      key: "p0",
      header: "P0",
      numeric: true,
      sortValue: (r) => r.p0,
      render: (r) => formatPrice(r.p0, 2),
    },
    {
      key: "p1",
      header: "P1",
      numeric: true,
      sortValue: (r) => r.p1,
      render: (r) => formatPrice(r.p1, 2),
    },
    {
      key: "fx0",
      header: "FX0 (to GBP)",
      numeric: true,
      sortValue: (r) => r.fx0ToGbp,
      render: (r) => formatPrice(r.fx0ToGbp, 4),
    },
    {
      key: "fx1",
      header: "FX1 (to GBP)",
      numeric: true,
      sortValue: (r) => r.fx1ToGbp,
      render: (r) => formatPrice(r.fx1ToGbp, 4),
    },
    {
      key: "local",
      header: "Local",
      numeric: true,
      sortValue: (r) => r.localPnlGbp,
      render: (r) => fmtSignedGbp(r.localPnlGbp),
    },
    {
      key: "fx",
      header: "FX",
      numeric: true,
      sortValue: (r) => r.fxPnlGbp,
      render: (r) => fmtSignedGbp(r.fxPnlGbp),
    },
    {
      key: "cross",
      header: "Cross",
      numeric: true,
      sortValue: (r) => r.crossPnlGbp,
      render: (r) => fmtSignedGbp(r.crossPnlGbp),
    },
    {
      key: "total",
      header: "Total (GBP)",
      numeric: true,
      sortValue: (r) => r.totalPnlGbp,
      render: (r) => fmtSignedGbp(r.totalPnlGbp),
    },
  ];

  const ccyTotals: TotalsRow[] = decomp
    ? [
        {
          key: "ccy-total",
          accent: ["total"],
          cells: {
            currency: "TOTAL",
            count: decomp.rows.length,
            mv: formatMoney(decomp.totalMarketValueGbp, "GBP"),
            local: fmtSignedGbp(decomp.localPnlGbp),
            fx: fmtSignedGbp(decomp.fxPnlGbp),
            cross: fmtSignedGbp(decomp.crossPnlGbp),
            total: (
              <span className="pnl-accent">
                {decomp.totalPnlGbp > 0 ? `+${formatMoney(decomp.totalPnlGbp, "GBP")}` : formatMoney(decomp.totalPnlGbp, "GBP")}
              </span>
            ),
          },
        },
      ]
    : [];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">FX Decomposition — {windowKey === "SI" ? "Since Inception" : windowKey}</h2>
          <span className="rs-head__sub">
            Exact identity: q·(P1·FX1 − P0·FX0) = q·(P1 − P0)·FX0 + q·P0·(FX1 − FX0) + q·(P1 − P0)·(FX1 − FX0)
            {data.updatedAt ? ` · ${formatTimestamp(data.updatedAt)}` : ""}
          </span>
        </div>
        <div className="rs-actions">
          <Button onClick={data.reload} disabled={data.loading}>Refresh</Button>
          <Button onClick={() => setSubpage("")}>Summary</Button>
          <Button onClick={() => setSubpage("SECTOR")}>Sector</Button>
          <Button onClick={() => openCommand("FX", { subpage: "EXP", mode: "split" })}>FX EXP</Button>
        </div>
      </div>

      <div className="rs-controls">
        <WindowSelector value={windowKey} onChange={onWindowChange} />
      </div>

      {data.loading ? (
        <LoadingRows rows={8} />
      ) : data.error && !decomp ? (
        <ErrorState message="Could not load FX P&L decomposition." details={data.error} onRetry={data.reload} />
      ) : !decomp || decomp.rows.length === 0 ? (
        <EmptyState>No holdings available for FX decomposition.</EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Total GBP P&amp;L</span>
              <span className="rs-cell__value">{fmtSignedGbp(decomp.totalPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Local Return</span>
              <span className="rs-cell__value">{fmtSignedGbp(decomp.localPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">FX Translation</span>
              <span className="rs-cell__value">{fmtSignedGbp(decomp.fxPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Cross Term</span>
              <span className="rs-cell__value">{fmtSignedGbp(decomp.crossPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Identity Residual</span>
              <span className="rs-cell__value">{formatMoney(decomp.residualGbp, "GBP")}</span>
            </div>
          </div>

          <DecompGroupedChart
            title={`Per-Currency Decomposition (${windowKey})`}
            source="Local vs FX vs Cross term in GBP"
            data={chartData}
          />

          <DataTable
            label="Per-currency P&L decomposition"
            columns={ccyColumns}
            rows={decomp.byCurrency}
            rowKey={(r) => r.currency}
            totals={ccyTotals}
            exportCsv={`pnl-fx-currency-${windowKey.toLowerCase()}`}
          />

          <p className="pnl-note">
            London listings quoted in GBX (pence) convert to GBP at fixed 0.0100 with zero FX translation and zero cross term.
          </p>

          <DataTable
            label="Per-holding Local vs FX vs Cross decomposition"
            columns={holdingColumns}
            rows={decomp.rows}
            rowKey={(r) => r.securityId}
            initialSort={{ key: "total", dir: "desc" }}
            exportCsv={`pnl-fx-holdings-${windowKey.toLowerCase()}`}
          />
        </>
      )}
    </div>
  );
}
