import type { Trade } from "@shared/api";
import { formatDay, formatTimestamp } from "@shared/format";
import { DetailModal } from "./DetailModal";
import { useOpenCommand } from "./windowActions";

function tradeFxNumber(t: Trade): number | null {
  const ccy = t.currency.toUpperCase();
  if (ccy === "GBP") return 1;
  if (ccy === "GBX") return 0.01;
  if (!t.fxRate) return null;
  const n = Number(t.fxRate);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function formatGbpValue(t: Trade): string {
  const fx = tradeFxNumber(t);
  if (fx === null) return "–";
  const val = Number(t.quantity) * Number(t.price) * fx;
  if (!Number.isFinite(val)) return "–";
  return `£${val.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function safeTimestamp(iso: string | null | undefined): string {
  if (!iso) return "–";
  try {
    return formatTimestamp(iso);
  } catch {
    return iso;
  }
}

export function TradeDetailModal({ trade, onClose }: { trade: Trade; onClose: () => void }) {
  const openCommand = useOpenCommand();
  const fxNum = tradeFxNumber(trade);
  const fxLabel = fxNum !== null ? (trade.currency.toUpperCase() === "GBP" ? "1" : trade.currency.toUpperCase() === "GBX" ? "0.01" : Number(trade.fxRate).toFixed(4)) : "–";

  const items: { label: string; value: string }[] = [
    { label: "Trade ID", value: trade.tradeId },
    { label: "Status", value: trade.status },
    { label: "Side", value: trade.side },
    { label: "Symbol", value: `${trade.symbol} (${trade.exchange})` },
    { label: "Security", value: trade.name },
    { label: "Quantity", value: trade.quantity },
    { label: "Price", value: `${trade.price} ${trade.currency}` },
    { label: "FX to GBP", value: fxLabel },
    { label: "GBP Value", value: formatGbpValue(trade) },
    { label: "Fees", value: `${trade.fees} ${trade.currency}` },
    { label: "Settlement Ccy", value: trade.settlementCurrency ?? "–" },
    { label: "FX Policy", value: trade.fxPolicy ?? "–" },
    { label: "Trade Date", value: formatDay(trade.tradeDate) },
    { label: "Settle Date", value: trade.settleDate ? formatDay(trade.settleDate) : "–" },
    { label: "Price Source", value: trade.execPriceSource ?? "–" },
    { label: "Sizing Mode", value: trade.sizingMode ?? "–" },
    { label: "Proposed By", value: trade.proposedBy ?? trade.createdBy },
    { label: "Booked / Created (UK)", value: safeTimestamp(trade.createdAt) },
    { label: "Version", value: `v${trade.version}` },
  ];

  if (trade.approvedBy || trade.approvedAt) {
    items.push({ label: "Approved By", value: trade.approvedBy ?? "–" });
    if (trade.approvedAt) items.push({ label: "Approved At (UK)", value: safeTimestamp(trade.approvedAt) });
  }
  if (trade.rejectedBy || trade.rejectedAt) {
    items.push({ label: "Rejected By", value: trade.rejectedBy ?? "–" });
    if (trade.rejectedAt) items.push({ label: "Rejected At (UK)", value: safeTimestamp(trade.rejectedAt) });
  }
  if (trade.supersedes) {
    items.push({ label: "Supersedes", value: trade.supersedes });
  }
  if (trade.linkedTradeId) {
    items.push({ label: "Linked Trade ID", value: trade.linkedTradeId });
  }

  return (
    <DetailModal
      title={`${trade.side.toUpperCase()} ${trade.quantity} ${trade.symbol}`}
      subtitle={`${trade.name} · ${trade.status.toUpperCase()} · ${formatDay(trade.tradeDate)}`}
      onClose={onClose}
      testId="trade-detail-modal"
      headerActions={
        <>
          {trade.exchange.toUpperCase() !== "CASH" && (
            <button
              type="button"
              className="ui-button"
              onClick={() => openCommand("SEC", { ticker: trade.symbol, mode: "tab" })}
            >
              Open {trade.symbol}
            </button>
          )}
          <button
            type="button"
            className="ui-button"
            onClick={() => openCommand("AUDIT", { options: { table: "trades" }, mode: "tab" })}
          >
            Audit trail
          </button>
        </>
      }
    >
      <div className="ui-kv-grid">
        {items.map((item) => (
          <div key={item.label} className="ui-kv">
            <span className="ui-kv__label">{item.label}</span>
            <span className="ui-kv__value">{item.value}</span>
          </div>
        ))}
      </div>
      {trade.rejectionReason && (
        <div className="ui-kv">
          <span className="ui-kv__label">Rejection Reason</span>
          <span className="ui-kv__value">{trade.rejectionReason}</span>
        </div>
      )}
      {trade.note && (
        <div className="ui-kv">
          <span className="ui-kv__label">Note</span>
          <span className="ui-kv__value">{trade.note}</span>
        </div>
      )}
    </DetailModal>
  );
}
