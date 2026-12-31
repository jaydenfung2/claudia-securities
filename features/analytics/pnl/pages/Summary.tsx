import { useMemo } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay, formatMoney, formatPct, formatTimestamp } from "@shared/format";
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
import { DivergingBarChart, fmtSignedGbp, WindowSelector } from "../components";
import { parsePnlWindow, type HoldingPnlRow, type PnlWindow } from "../pnlMath";
import { usePnlData } from "../usePnlData";
import "../pnl.css";

export default function Summary({ ticker, options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const openCommand = useOpenCommand();
  const windowKey = parsePnlWindow(options["window"]);

  const data = usePnlData(windowKey, ticker);
  const decomp = data.decomp;

  useWindowStatus({
    source: `P&L Summary (${windowKey}${ticker ? ` · ${ticker}` : ""})`,
    rows: decomp ? decomp.rows.length : null,
    updatedAt: data.updatedAt,
    stale: data.anyStale,
  });

  const onWindowChange = (w: PnlWindow) => setOptions({ window: w });

  const chartData = useMemo(() => {
    if (!decomp) return [];
    const combined = [...decomp.topContributors.slice(0, 5), ...decomp.bottomContributors.slice(0, 5).reverse()];
    return combined.map((r) => ({ label: r.symbol, value: r.totalPnlGbp }));
  }, [decomp]);

  const columns: Column<HoldingPnlRow>[] = [
    {
      key: "symbol",
      header: "Ticker",
      sortValue: (r) => r.symbol,
      render: (r) => (
        <span className="rs-actions">
          <TickerLink symbol={r.symbol} />
          {r.currency === "GBX" ? <span className="rs-tag">GBX</span> : null}
          {r.addedSinceDate ? (
            <span className="rs-tag" title={`Position opened ${r.addedSinceDate}`}>
              since {formatDay(r.addedSinceDate)}
            </span>
          ) : null}
          {r.stale ? <span className="rs-tag">stale</span> : null}
        </span>
      ),
    },
    {
      key: "side",
      header: "Side",
      sortValue: (r) => r.side,
      render: (r) => (
        <span className={`rs-tag${r.side === "SHORT" ? " rs-tag--down" : " rs-tag--accent"}`}>{r.side}</span>
      ),
    },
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
      header: "Cross",
      numeric: true,
      sortValue: (r) => r.crossPnlGbp,
      render: (r) => fmtSignedGbp(r.crossPnlGbp),
    },
    {
      key: "total",
      header: "Total P&L (GBP)",
      numeric: true,
      sortValue: (r) => r.totalPnlGbp,
      render: (r) => fmtSignedGbp(r.totalPnlGbp),
    },
    {
      key: "ret",
      header: "Return %",
      numeric: true,
      sortValue: (r) => r.totalReturnPct ?? null,
      render: (r) =>
        r.totalReturnPct !== null ? (
          <span className={r.totalReturnPct >= 0 ? "rs-up" : "rs-down"}>
            {formatPct(r.totalReturnPct, { signed: true })}
          </span>
        ) : (
          <span className="rs-muted">—</span>
        ),
    },
  ];

  const totals: TotalsRow[] = decomp
    ? [
        {
          key: "totals",
          accent: ["total"],
          cells: {
            symbol: `TOTAL (${decomp.rows.length})`,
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
          <h2 className="rs-head__title">
            P&amp;L Summary — {windowKey}
            {ticker ? ` (${ticker})` : ""}
          </h2>
          <span className="rs-head__sub">
            {data.portfolioName ?? "Portfolio"} · Exact Local + FX + Cross GBP decomposition
            {data.updatedAt ? ` · ${formatTimestamp(data.updatedAt)}` : ""}
          </span>
        </div>
        <div className="rs-actions">
          <Button onClick={data.reload} disabled={data.loading}>Refresh</Button>
          <Button onClick={() => setSubpage("FACTOR")}>Factor P&amp;L</Button>
          <Button onClick={() => setSubpage("FX")}>FX Breakdown</Button>
          <Button onClick={() => setSubpage("SECTOR")}>Sector</Button>
          <Button onClick={() => openCommand("PORT", { mode: "split" })}>PORT</Button>
        </div>
      </div>

      <div className="rs-controls">
        <WindowSelector value={windowKey} onChange={onWindowChange} />
      </div>

      {data.loading ? (
        <LoadingRows rows={8} />
      ) : data.error && !decomp ? (
        <ErrorState message="Could not load P&L decomposition." details={data.error} onRetry={data.reload} />
      ) : !decomp || decomp.rows.length === 0 ? (
        <EmptyState>
          {ticker
            ? `No active position found for ${ticker}. Clear the ticker or book trades in TRADE.`
            : "No active non-cash positions found. Book a trade in TRADE to compute P&L decomposition."}
        </EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Total P&amp;L ({windowKey})</span>
              <span className="rs-cell__value">{fmtSignedGbp(decomp.totalPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Local Asset P&amp;L</span>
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
              <span className="rs-cell__label">Long P&amp;L ({decomp.long.count})</span>
              <span className="rs-cell__value">{fmtSignedGbp(decomp.long.totalPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Short P&amp;L ({decomp.short.count})</span>
              <span className="rs-cell__value">{fmtSignedGbp(decomp.short.totalPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Realised (Cum.)</span>
              <span className="rs-cell__value">{fmtSignedGbp(decomp.realisedGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Unrealised (AVCO)</span>
              <span className="rs-cell__value">{fmtSignedGbp(decomp.unrealisedGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Current Sharpe</span>
              <span className="rs-cell__value">
                {data.actualRisk?.sharpe !== null && data.actualRisk?.sharpe !== undefined
                  ? data.actualRisk.sharpe.toFixed(2)
                  : "—"}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Current Alpha (Ann.)</span>
              <span
                className={`rs-cell__value${
                  data.actualRisk?.alphaAnnPct !== null && data.actualRisk?.alphaAnnPct !== undefined
                    ? data.actualRisk.alphaAnnPct >= 0
                      ? " rs-up"
                      : " rs-down"
                    : ""
                }`}
              >
                {data.actualRisk?.alphaAnnPct !== null && data.actualRisk?.alphaAnnPct !== undefined
                  ? formatPct(data.actualRisk.alphaAnnPct, { signed: true })
                  : "—"}
              </span>
            </div>
          </div>

          {data.anyTruncated && (
            <p className="pnl-warn">
              One or more holdings had shorter price history than the full {windowKey} window; using earliest available close as baseline.
            </p>
          )}

          {chartData.length > 0 && (
            <DivergingBarChart
              title={`Top & Bottom Contributors (${windowKey})`}
              source="MTM holdings · Local + FX + Cross"
              data={chartData}
              unit="GBP"
            />
          )}

          <DataTable
            label={`P&L contributors for ${windowKey}`}
            columns={columns}
            rows={decomp.rows}
            rowKey={(r) => r.securityId}
            totals={totals}
            initialSort={{ key: "total", dir: "desc" }}
            exportCsv={`pnl-summary-${windowKey.toLowerCase()}`}
          />
        </>
      )}
    </div>
  );
}
