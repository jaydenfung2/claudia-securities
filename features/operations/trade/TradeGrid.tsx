import { useState, type ReactNode } from "react";
import { formatDay, formatTime } from "@shared/format";
import type { Trade } from "@shared/api";
import { Amount, DataTable, TradeDetailModal, type Column } from "@shared/ui";

function signedOffText(t: Trade): string {
  if (t.approvedBy) return t.approvedBy;
  if (t.status === "rejected") return t.rejectedBy ? `Rejected (${t.rejectedBy})` : "Rejected";
  if (t.status === "proposed") return "Pending";
  return "–";
}

/** Trades table. `actions` adds a last column (Approve/Reject/Amend/Cancel on the blotter). Cancelled rows are hidden unless `includeCancelled` is true. */
export function TradeGrid({
  trades,
  label,
  actions,
  exportCsv = "trade-blotter",
  includeCancelled = false,
}: {
  trades: Trade[];
  label: string;
  actions?: (t: Trade) => ReactNode;
  exportCsv?: string | false;
  includeCancelled?: boolean;
}) {
  const [inspected, setInspected] = useState<Trade | null>(null);
  const visibleTrades = includeCancelled ? trades : trades.filter((t) => t.status !== "cancelled");

  const columns: Column<Trade>[] = [
    { key: "tradeDate", header: "Trade date", render: (t) => formatDay(t.tradeDate), sortValue: (t) => t.tradeDate },
    { key: "createdAt", header: "Time", render: (t) => formatTime(t.createdAt), sortValue: (t) => t.createdAt },
    { key: "side", header: "Side", render: (t) => t.side, sortValue: (t) => t.side },
    { key: "symbol", header: "Symbol", render: (t) => t.symbol, sortValue: (t) => t.symbol },
    { key: "quantity", header: "Quantity", numeric: true, render: (t) => <Amount kind="qty" value={t.quantity} />, sortValue: (t) => Number(t.quantity) },
    { key: "price", header: "Price", numeric: true, render: (t) => <Amount kind="price" value={t.price} />, sortValue: (t) => Number(t.price) },
    { key: "fxRate", header: "FX to GBP", numeric: true, render: (t) => (t.fxRate ? Number(t.fxRate).toFixed(4) : "–"), sortValue: (t) => (t.fxRate ? Number(t.fxRate) : null) },
    {
      key: "gbpValue",
      header: "GBP Value",
      numeric: true,
      render: (t) => {
        const fx = t.currency === "GBP" ? 1 : t.currency === "GBX" ? 0.01 : t.fxRate ? Number(t.fxRate) : null;
        if (fx === null || !Number.isFinite(fx)) return "–";
        return `£${(Number(t.quantity) * Number(t.price) * fx).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      },
      sortValue: (t) => {
        const fx = t.currency === "GBP" ? 1 : t.currency === "GBX" ? 0.01 : t.fxRate ? Number(t.fxRate) : null;
        return fx !== null ? Number(t.quantity) * Number(t.price) * fx : null;
      },
    },
    { key: "fees", header: "Fees", numeric: true, render: (t) => <Amount kind="money" value={t.fees} />, sortValue: (t) => Number(t.fees) },
    { key: "currency", header: "Ccy", render: (t) => t.currency, sortValue: (t) => t.currency },
    { key: "settleDate", header: "Settle", render: (t) => (t.settleDate ? formatDay(t.settleDate) : ""), sortValue: (t) => t.settleDate ?? "" },
    { key: "status", header: "Status", render: (t) => t.status, sortValue: (t) => t.status },
    { key: "proposedBy", header: "Proposed by", render: (t) => t.proposedBy ?? t.createdBy, sortValue: (t) => t.proposedBy ?? t.createdBy },
    {
      key: "signedOffBy",
      header: "Signed off by",
      render: (t) => (
        <span title={t.status === "rejected" && t.rejectionReason ? t.rejectionReason : undefined}>
          {signedOffText(t)}
        </span>
      ),
      sortValue: (t) => signedOffText(t),
      csvValue: (t) => {
        if (t.approvedBy) return t.approvedBy;
        if (t.status === "rejected") return t.rejectedBy ? `Rejected (${t.rejectedBy})` : "Rejected";
        if (t.status === "proposed") return "Pending";
        return "";
      },
    },
    {
      key: "note",
      header: "Note",
      render: (t) =>
        t.note ? (
          <span
            title={t.note}
            style={{
              display: "inline-block",
              maxWidth: 160,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              verticalAlign: "bottom",
            }}
          >
            {t.note}
          </span>
        ) : (
          <span className="muted">–</span>
        ),
      sortValue: (t) => t.note ?? "",
    },
    ...(actions
      ? [
          {
            key: "actions",
            header: "",
            csvExclude: true,
            render: (t: Trade) => (
              <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                {actions(t)}
              </span>
            ),
          },
        ]
      : []),
  ];
  return (
    <>
      <DataTable
        label={label}
        columns={columns}
        rows={visibleTrades}
        rowKey={(t) => t.tradeId}
        rowClassName={(t) => (t.status === "booked" ? undefined : "muted")}
        onRowClick={(t) => setInspected(t)}
        exportCsv={exportCsv}
      />
      {inspected && <TradeDetailModal trade={inspected} onClose={() => setInspected(null)} />}
    </>
  );
}
