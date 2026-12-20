import { useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { useApi, usePortfolio, type Position, type Trade } from "@shared/api";
import { formatDay, formatMoney, formatQty, todayUk } from "@shared/format";
import { usePrices } from "@shared/market";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  useSetSubpage,
  useWindowStatus,
  type Column,
  type TotalsRow,
} from "@shared/ui";
import { buildSettlementLadder, type SettlementBucket, type SettlementTradeItem } from "../cashMath";
import "../cash.css";

const flowClass = (n: number) => (Math.abs(n) < 0.005 ? "rs-muted" : n > 0 ? "rs-up" : "rs-down");

const fmtSigned = (n: number, ccy: string): string => {
  if (Math.abs(n) < 0.005) return formatMoney(0, ccy);
  const text = formatMoney(n, ccy);
  return n > 0 ? `+${text}` : text;
};

export default function Settlement(_props: FeaturePageProps) {
  void _props;
  const { portfolio, error: pError, retry } = usePortfolio();
  const setSubpage = useSetSubpage();

  const pid = portfolio?.portfolioId ?? null;
  const baseCcy = (portfolio?.baseCurrency ?? "GBP").toUpperCase();
  const today = useMemo(() => todayUk(), []);

  const [statusFilter, setStatusFilter] = useState<"all" | "booked" | "proposed">("all");
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const posRes = useApi<Position[]>(pid ? `/api/portfolio/${encodeURIComponent(pid)}/positions` : null);
  const trRes = useApi<Trade[]>(pid ? `/api/portfolio/${encodeURIComponent(pid)}/trades?limit=200` : null);
  const priceIds = useMemo(() => (posRes.data ?? []).filter((p) => Number(p.quantity) !== 0).map((p) => p.securityId), [posRes.data]);
  const prices = usePrices(priceIds);

  const ladder = useMemo(
    () =>
      buildSettlementLadder({
        trades: trRes.data ?? [],
        today,
        baseCurrency: baseCcy,
        fx: prices.fx,
        statusFilter,
      }),
    [trRes.data, today, baseCcy, prices.fx, statusFilter],
  );

  const activeBucket = useMemo(() => {
    if (selectedDate) return ladder.buckets.find((b) => b.settleDate === selectedDate) ?? null;
    return ladder.buckets[0] ?? null;
  }, [ladder.buckets, selectedDate]);

  useWindowStatus({
    source: "Settlement ladder",
    rows: ladder.buckets.length,
    updatedAt: trRes.updatedAt,
  });

  const bucketCols: Column<SettlementBucket>[] = useMemo(
    () => [
      {
        key: "settleDate",
        header: "Settle Date",
        sortValue: (b) => b.settleDate,
        render: (b) => <strong>{formatDay(b.settleDate)}</strong>,
      },
      {
        key: "daysOut",
        header: "T+",
        numeric: true,
        sortValue: (b) => b.daysOut,
        render: (b) => (b.daysOut === 0 ? "T+0" : `T+${b.daysOut}`),
      },
      {
        key: "status",
        header: "Status",
        render: (b) => (
          <span className="cash-ccy-pills">
            {b.bookedCount > 0 && <span className="rs-tag rs-tag--accent">{b.bookedCount} booked</span>}
            {b.proposedCount > 0 && <span className="rs-tag">{b.proposedCount} proposed</span>}
          </span>
        ),
      },
      {
        key: "netByCurrency",
        header: "Net by Currency",
        render: (b) => (
          <span className="cash-ccy-pills">
            {Object.entries(b.netByCurrency)
              .sort(([a], [c]) => a.localeCompare(c))
              .map(([ccy, amt]) => (
                <span key={ccy} className={`cash-ccy-pill ${flowClass(amt)}`}>
                  {fmtSigned(amt, ccy)}
                </span>
              ))}
          </span>
        ),
      },
      {
        key: "bookedNetBase",
        header: `Booked (${baseCcy})`,
        numeric: true,
        sortValue: (b) => b.bookedNetBase,
        render: (b) => <span className={flowClass(b.bookedNetBase)}>{fmtSigned(b.bookedNetBase, baseCcy)}</span>,
      },
      {
        key: "proposedNetBase",
        header: `Proposed (${baseCcy})`,
        numeric: true,
        sortValue: (b) => b.proposedNetBase,
        render: (b) => <span className={flowClass(b.proposedNetBase)}>{fmtSigned(b.proposedNetBase, baseCcy)}</span>,
      },
      {
        key: "netBase",
        header: `Net Flow (${baseCcy})`,
        numeric: true,
        sortValue: (b) => b.netBase,
        render: (b) => <span className={flowClass(b.netBase)}>{fmtSigned(b.netBase, baseCcy)}</span>,
      },
      {
        key: "cumulativeBase",
        header: `Cumulative (${baseCcy})`,
        numeric: true,
        sortValue: (b) => b.cumulativeBase,
        render: (b) => <span className={flowClass(b.cumulativeBase)}>{fmtSigned(b.cumulativeBase, baseCcy)}</span>,
      },
    ],
    [baseCcy],
  );

  const detailCols: Column<SettlementTradeItem>[] = useMemo(
    () => [
      {
        key: "status",
        header: "Status",
        sortValue: (t) => t.status,
        render: (t) => (
          <span className={`rs-tag ${t.status === "booked" ? "rs-tag--accent" : ""}`}>
            {t.status.toUpperCase()}
          </span>
        ),
      },
      {
        key: "symbol",
        header: "Symbol",
        sortValue: (t) => t.symbol,
        render: (t) => <strong>{t.symbol}</strong>,
      },
      {
        key: "side",
        header: "Side",
        sortValue: (t) => t.side,
        render: (t) => t.side.toUpperCase(),
      },
      {
        key: "tradeDate",
        header: "Trade Date",
        sortValue: (t) => t.tradeDate,
        render: (t) => formatDay(t.tradeDate),
      },
      {
        key: "quantity",
        header: "Qty",
        numeric: true,
        sortValue: (t) => t.quantity,
        render: (t) => formatQty(t.quantity),
      },
      {
        key: "price",
        header: "Price",
        numeric: true,
        sortValue: (t) => t.price,
        render: (t) => `${t.price.toFixed(2)} ${t.currency}`,
      },
      {
        key: "cashFlowLocal",
        header: "Cash Flow (Local)",
        numeric: true,
        sortValue: (t) => t.cashFlowLocal,
        render: (t) => <span className={flowClass(t.cashFlowLocal)}>{fmtSigned(t.cashFlowLocal, t.currency)}</span>,
      },
      {
        key: "cashFlowBase",
        header: `Cash Flow (${baseCcy})`,
        numeric: true,
        sortValue: (t) => t.cashFlowBase,
        render: (t) => <span className={flowClass(t.cashFlowBase)}>{fmtSigned(t.cashFlowBase, baseCcy)}</span>,
      },
    ],
    [baseCcy],
  );

  const totals: TotalsRow[] = useMemo(
    () => [
      {
        key: "settle-total",
        cells: {
          settleDate: "Total Unsettled",
          status: `${ladder.bookedTradeCount} booked / ${ladder.proposedTradeCount} proposed`,
          netBase: fmtSigned(ladder.totalNetBase, baseCcy),
        },
        accent: ["netBase"],
      },
    ],
    [ladder.bookedTradeCount, ladder.proposedTradeCount, ladder.totalNetBase, baseCcy],
  );

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (trRes.error && !trRes.data) return <ErrorState message="Could not load trades." details={trRes.error.message} onRetry={trRes.reload} />;
  if (!portfolio || !trRes.data) return <LoadingRows />;

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Settlement Ladder — T+1 / T+2</h2>
          <div className="rs-head__sub">Unsettled trades with settle date on or after {formatDay(today)} (UK date)</div>
        </div>
        <div className="rs-actions">
          <div className="rs-group" role="group" aria-label="Trade status filter">
            <Button className={statusFilter === "all" ? "rs-on" : ""} onClick={() => setStatusFilter("all")}>All</Button>
            <Button className={statusFilter === "booked" ? "rs-on" : ""} onClick={() => setStatusFilter("booked")}>Booked</Button>
            <Button className={statusFilter === "proposed" ? "rs-on" : ""} onClick={() => setStatusFilter("proposed")}>Proposed</Button>
          </div>
          <Button onClick={() => setSubpage("")}>Balances</Button>
          <Button onClick={() => setSubpage("SWEEP")}>FX Sweep</Button>
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Settling Dates</span>
          <span className="rs-cell__value">{ladder.buckets.length}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Booked Trades</span>
          <span className="rs-cell__value">{ladder.bookedTradeCount}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Proposed Trades</span>
          <span className="rs-cell__value">{ladder.proposedTradeCount}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Gross Inflows</span>
          <span className="rs-cell__value rs-up">{fmtSigned(ladder.totalInflowBase, baseCcy)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Gross Outflows</span>
          <span className="rs-cell__value rs-down">{fmtSigned(ladder.totalOutflowBase, baseCcy)}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Net Settlement ({baseCcy})</span>
          <span className={`rs-cell__value ${flowClass(ladder.totalNetBase)}`}>{fmtSigned(ladder.totalNetBase, baseCcy)}</span>
        </div>
      </div>

      {ladder.buckets.length === 0 ? (
        <EmptyState>
          No unsettled {statusFilter === "all" ? "booked or proposed" : statusFilter} trades with settle date on or after {formatDay(today)}. Book a trade with TRADE to populate the ladder.
        </EmptyState>
      ) : (
        <>
          <DataTable
            label="Settlement ladder"
            columns={bucketCols}
            rows={ladder.buckets}
            rowKey={(b) => b.settleDate}
            initialSort={{ key: "settleDate", dir: "asc" }}
            totals={totals}
            selectedKey={activeBucket?.settleDate ?? null}
            onRowClick={(b) => setSelectedDate(b.settleDate)}
            exportCsv="cash-settlement-ladder"
          />

          {activeBucket && (
            <div className="rs-card" style={{ marginTop: 10 }}>
              <div className="cash-detail-head">
                <h3 className="rs-card__title" style={{ margin: 0 }}>
                  Trades Settling {formatDay(activeBucket.settleDate)} ({activeBucket.trades.length})
                </h3>
                <span className={`cash-mono ${flowClass(activeBucket.netBase)}`}>
                  Net {fmtSigned(activeBucket.netBase, baseCcy)}
                </span>
              </div>
              <DataTable
                label={`Trades settling ${activeBucket.settleDate}`}
                columns={detailCols}
                rows={activeBucket.trades}
                rowKey={(t) => t.tradeId}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
