import { useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatMoney, formatTimestamp } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
  type TotalsRow,
} from "@shared/ui";
import { DivergingBarChart, fmtSignedGbp, HoldingFilter, WindowSelector, type HoldingFilterMode } from "../components";
import { computePnlDecomposition, parsePnlWindow, type PnlWindow, type SectorPnlRow } from "../pnlMath";
import { usePnlData } from "../usePnlData";
import "../pnl.css";

interface SideSplitRow {
  side: string;
  count: number;
  marketValueGbp: number;
  localPnlGbp: number;
  fxPnlGbp: number;
  crossPnlGbp: number;
  totalPnlGbp: number;
}

export default function SectorBreakdown({ ticker, options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const optFrom = /^\d{4}-\d{2}-\d{2}$/.test(options["from"] ?? "") ? options["from"]! : "";
  const optTo = /^\d{4}-\d{2}-\d{2}$/.test(options["to"] ?? "") ? options["to"]! : "";
  const windowKey = optFrom || optTo ? "CUSTOM" : parsePnlWindow(options["window"]);
  const [holdingFilter, setHoldingFilter] = useState<HoldingFilterMode>("all");

  const data = usePnlData(windowKey, ticker, optFrom || null, optTo || null);
  const fullDecomp = data.decomp;
  const closedCount = useMemo(
    () => (fullDecomp?.rows ?? []).filter((r) => r.closed).length,
    [fullDecomp],
  );
  const decomp = useMemo(() => {
    if (!fullDecomp || holdingFilter === "all") return fullDecomp;
    const keep = fullDecomp.rows.filter((r) => (holdingFilter === "closed" ? r.closed : !r.closed));
    return computePnlDecomposition(
      keep.map((r) => ({
        securityId: r.securityId,
        symbol: r.symbol,
        exchange: r.exchange,
        listingId: r.listingId,
        name: r.name,
        assetClass: r.assetClass,
        currency: r.currency,
        quantity: r.quantity,
        p0: r.p0,
        p1: r.p1,
        fx0ToGbp: r.fx0ToGbp,
        fx1ToGbp: r.fx1ToGbp,
        sector: r.sector,
        realisedGbp: r.realisedGbp,
        unrealisedAvcoGbp: r.unrealisedAvcoGbp,
        closed: r.closed,
        closedDate: r.closedDate,
        heldSide: r.side,
        closedCostBasisGbp: r.closed ? r.startValueGbp : undefined,
        extraLocalPnlGbp: r.closed ? r.localPnlGbp : 0,
        extraFxPnlGbp: r.closed ? r.fxPnlGbp : 0,
        extraCrossPnlGbp: r.closed ? r.crossPnlGbp : 0,
      })),
    );
  }, [fullDecomp, holdingFilter]);

  useWindowStatus({
    source: `P&L Sector Breakdown (${windowKey} · ${data.sectorsLoaded}/${data.sectorsTotal} live Yahoo sectors)`,
    rows: decomp ? decomp.bySector.length : null,
    updatedAt: data.updatedAt,
    stale: data.anyStale,
  });

  const onWindowChange = (w: PnlWindow) => setOptions({ window: w, from: null, to: null });
  const onCustomChange = (from: string, to: string) =>
    setOptions({ window: "CUSTOM", from: from || null, to: to || null });

  const chartData = useMemo(
    () => (decomp?.bySector ?? []).map((s) => ({ label: s.sector, value: s.totalPnlGbp })),
    [decomp],
  );

  const sideRows: SideSplitRow[] = useMemo(() => {
    if (!decomp) return [];
    return [
      { side: "LONG", ...decomp.long },
      { side: "SHORT", ...decomp.short },
    ];
  }, [decomp]);

  const sectorColumns: Column<SectorPnlRow>[] = [
    {
      key: "sector",
      header: "Sector",
      sortValue: (r) => r.sector,
      render: (r) => <strong>{r.sector}</strong>,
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
      key: "long",
      header: "Long P&L",
      numeric: true,
      sortValue: (r) => r.longPnlGbp,
      render: (r) => fmtSignedGbp(r.longPnlGbp),
    },
    {
      key: "short",
      header: "Short P&L",
      numeric: true,
      sortValue: (r) => r.shortPnlGbp,
      render: (r) => fmtSignedGbp(r.shortPnlGbp),
    },
    {
      key: "total",
      header: "Total (GBP)",
      numeric: true,
      sortValue: (r) => r.totalPnlGbp,
      render: (r) => fmtSignedGbp(r.totalPnlGbp),
    },
    {
      key: "symbols",
      header: "Symbols",
      render: (r) => <span className="rs-muted">{r.symbols.join(", ")}</span>,
    },
  ];

  const sideColumns: Column<SideSplitRow>[] = [
    {
      key: "side",
      header: "Side",
      sortValue: (r) => r.side,
      render: (r) => (
        <span className={`rs-tag${r.side === "SHORT" ? " rs-tag--down" : " rs-tag--accent"}`}>{r.side}</span>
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

  const sectorTotals: TotalsRow[] = decomp
    ? [
        {
          key: "sec-total",
          accent: ["total"],
          cells: {
            sector: "TOTAL",
            count: decomp.rows.length,
            mv: formatMoney(decomp.totalMarketValueGbp, "GBP"),
            local: fmtSignedGbp(decomp.localPnlGbp),
            fx: fmtSignedGbp(decomp.fxPnlGbp),
            long: fmtSignedGbp(decomp.long.totalPnlGbp),
            short: fmtSignedGbp(decomp.short.totalPnlGbp),
            total: (
              <span className="pnl-accent">
                {decomp.totalPnlGbp > 0 ? `+${formatMoney(decomp.totalPnlGbp, "GBP")}` : formatMoney(decomp.totalPnlGbp, "GBP")}
              </span>
            ),
          },
        },
      ]
    : [];

  const sideTotals: TotalsRow[] = decomp
    ? [
        {
          key: "side-total",
          accent: ["total"],
          cells: {
            side: "NET",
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

  const best = decomp?.bySector[0] ?? null;
  const worst = decomp && decomp.bySector.length > 0 ? decomp.bySector[decomp.bySector.length - 1] ?? null : null;

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Sector &amp; Side Breakdown — {windowKey === "SI" ? "Since Inception" : windowKey}</h2>
          <span className="rs-head__sub">
            Grouped by live Yahoo Finance sector (fallback: asset class / Other)
            {data.updatedAt ? ` · ${formatTimestamp(data.updatedAt)}` : ""}
          </span>
        </div>
        <div className="rs-actions">
          <Button onClick={data.reload} disabled={data.loading}>Refresh</Button>
          <Button onClick={() => setSubpage("")}>Summary</Button>
          <Button onClick={() => setSubpage("FX")}>FX Breakdown</Button>
        </div>
      </div>

      <div className="rs-controls">
        <WindowSelector
          value={windowKey}
          fromDate={data.fromDate}
          toDate={data.toDate}
          customFrom={optFrom}
          customTo={optTo}
          onChange={onWindowChange}
          onCustomChange={onCustomChange}
        />
        <HoldingFilter value={holdingFilter} closedCount={closedCount} onChange={setHoldingFilter} />
      </div>

      {data.loading ? (
        <LoadingRows rows={8} />
      ) : data.error && !decomp ? (
        <ErrorState message="Could not load sector breakdown." details={data.error} onRetry={data.reload} />
      ) : !decomp || decomp.rows.length === 0 ? (
        <EmptyState>No holdings available for sector attribution.</EmptyState>
      ) : (
        <>
          <div className="rs-strip">
            <div className="rs-cell">
              <span className="rs-cell__label">Sectors</span>
              <span className="rs-cell__value">{decomp.bySector.length}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Best Sector</span>
              <span className="rs-cell__value">
                {best ? (
                  <>
                    {best.sector} ({fmtSignedGbp(best.totalPnlGbp)})
                  </>
                ) : (
                  "—"
                )}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Worst Sector</span>
              <span className="rs-cell__value">
                {worst ? (
                  <>
                    {worst.sector} ({fmtSignedGbp(worst.totalPnlGbp)})
                  </>
                ) : (
                  "—"
                )}
              </span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Long Total</span>
              <span className="rs-cell__value">{fmtSignedGbp(decomp.long.totalPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Short Total</span>
              <span className="rs-cell__value">{fmtSignedGbp(decomp.short.totalPnlGbp)}</span>
            </div>
            <div className="rs-cell">
              <span className="rs-cell__label">Net Total</span>
              <span className="rs-cell__value">{fmtSignedGbp(decomp.totalPnlGbp)}</span>
            </div>
          </div>

          <DivergingBarChart
            title={`Sector P&L Attribution (${windowKey})`}
            source="Yahoo Finance assetProfile sector (fallback assetClass / Other)"
            data={chartData}
            unit="GBP"
          />

          <DataTable
            label="P&L by sector"
            columns={sectorColumns}
            rows={decomp.bySector}
            rowKey={(r) => r.sector}
            totals={sectorTotals}
            exportCsv={`pnl-sector-${windowKey.toLowerCase()}`}
          />

          <p className="pnl-note">Long vs Short P&amp;L Split ({windowKey})</p>
          <DataTable
            label="Long vs Short P&L split"
            columns={sideColumns}
            rows={sideRows}
            rowKey={(r) => r.side}
            totals={sideTotals}
          />
        </>
      )}
    </div>
  );
}
