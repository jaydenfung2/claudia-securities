import { formatDay, formatTimestamp } from "@shared/format";
import type { Trade } from "@shared/api";
import { Amount, DataTable, type Column } from "@shared/ui";

const columns: Column<Trade>[] = [
  { key: "tradeDate", header: "Trade date", render: (t) => formatDay(t.tradeDate), sortValue: (t) => t.tradeDate },
  { key: "symbol", header: "Symbol", render: (t) => t.symbol, sortValue: (t) => t.symbol },
  { key: "side", header: "Side", render: (t) => t.side, sortValue: (t) => t.side },
  { key: "quantity", header: "Quantity", numeric: true, render: (t) => <Amount kind="qty" value={t.quantity} />, sortValue: (t) => Number(t.quantity) },
  { key: "price", header: "Price", numeric: true, render: (t) => <Amount kind="price" value={t.price} />, sortValue: (t) => Number(t.price) },
  { key: "fees", header: "Fees", numeric: true, render: (t) => <Amount kind="money" value={t.fees} />, sortValue: (t) => Number(t.fees) },
  { key: "currency", header: "Ccy", render: (t) => t.currency },
  { key: "status", header: "Status", render: (t) => t.status, sortValue: (t) => t.status },
  { key: "createdBy", header: "By", render: (t) => t.createdBy },
  { key: "createdAt", header: "Booked", render: (t) => formatTimestamp(t.createdAt), sortValue: (t) => t.createdAt },
];

/** Read-only trades, newest first (the API order). Cancelled and amended rows are muted. */
export function TradesTable({ trades, label }: { trades: Trade[]; label: string }) {
  return (
    <DataTable
      label={label}
      columns={columns}
      rows={trades}
      rowKey={(t) => t.tradeId}
      rowClassName={(t) => (t.status === "booked" ? undefined : "muted")}
    />
  );
}
