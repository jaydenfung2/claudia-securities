import { useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { api, errorText, useApi, usePortfolio, type Trade, type TradeResult } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import { formatDay } from "@shared/format";
import {
  Button,
  DateField,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  SecurityPicker,
  Select,
  TextField,
  useOpenCommand,
  useWindowStatus,
} from "@shared/ui";
import type { SecurityHit } from "@shell/commandBar/tickerLookup";
import { confirmationText, TradeForm } from "../TradeForm";
import { TradeGrid } from "../TradeGrid";
import { usePresetSecurity } from "../usePresetSecurity";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = [
  { value: "", label: "all" },
  { value: "proposed", label: "proposed" },
  { value: "booked", label: "booked" },
  { value: "rejected", label: "rejected" },
  { value: "amended", label: "amended" },
];

export default function Blotter({ ticker, options }: FeaturePageProps) {
  const canTrade = useHasRole("trade");
  const canApprove = useHasRole("pm");
  const openCommand = useOpenCommand();
  const { portfolio, error: pError, retry } = usePortfolio();
  const preset = usePresetSecurity(ticker);
  const asked = options["date"];
  const [date, setDate] = useState(asked && DAY_RE.test(asked) ? asked : "");
  const [picked, setPicked] = useState<SecurityHit | null | undefined>(undefined);
  const [status, setStatus] = useState("");
  const [amending, setAmending] = useState<Trade | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const security = picked === undefined ? preset : picked;
  const query = new URLSearchParams({ limit: "200" });
  if (date) query.set("date", date);
  if (security) query.set("securityId", security.securityId);
  if (status) query.set("status", status);
  const base = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/trades` : null;
  // A ticker that has not resolved yet must not show the whole book for a moment.
  const waiting = ticker !== null && picked === undefined && preset === null;
  const { data, updatedAt, error, reload } = useApi<Trade[]>(base && !waiting ? `${base}?${query.toString()}` : null);
  const pendingRes = useApi<Trade[]>(base ? `${base}?status=proposed&limit=200` : null);
  const pendingCount = pendingRes.data?.length ?? 0;
  const visibleTrades = (data ?? []).filter((t) => t.status !== "cancelled");
  useWindowStatus({ source: "book", rows: data ? visibleTrades.length : null, updatedAt });

  const refreshAll = () => {
    reload();
    pendingRes.reload();
  };

  const approve = async (t: Trade) => {
    if (!base || busy) return;
    setBusy(true);
    try {
      const r = await api.post<TradeResult>(`${base}/${encodeURIComponent(t.tradeId)}/approve`, { version: t.version });
      setMessage({ kind: "success", text: confirmationText("Approved", r.trade, r.position) });
      refreshAll();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err, { versioned: true }) });
    } finally {
      setBusy(false);
    }
  };

  const reject = async (t: Trade) => {
    if (!base || busy) return;
    setBusy(true);
    try {
      const body: { version: number; reason?: string } = { version: t.version };
      if (rejectReason.trim()) body.reason = rejectReason.trim();
      const r = await api.post<TradeResult>(`${base}/${encodeURIComponent(t.tradeId)}/reject`, body);
      setRejecting(null);
      setRejectReason("");
      setMessage({ kind: "success", text: `Rejected ${r.trade.side} ${r.trade.quantity} ${r.trade.symbol}.` });
      refreshAll();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err, { versioned: true }) });
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (t: Trade) => {
    if (!base || busy) return;
    setBusy(true);
    try {
      const r = await api.post<TradeResult>(`${base}/${encodeURIComponent(t.tradeId)}/cancel`, { version: t.version });
      setCancelling(null);
      const text =
        t.status === "proposed"
          ? `Withdrew proposal ${r.trade.side} ${r.trade.quantity} ${r.trade.symbol}.`
          : `Cancelled ${r.trade.side} ${r.trade.quantity} ${r.trade.symbol}. Position now ${r.position.quantity}.`;
      setMessage({ kind: "success", text });
      refreshAll();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err, { versioned: true }) });
    } finally {
      setBusy(false);
    }
  };

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (!portfolio) return <LoadingRows />;

  const actions = canTrade
    ? (t: Trade) => {
        if (t.status === "proposed") {
          if (canApprove) {
            if (rejecting === t.tradeId) {
              return (
                <span style={{ display: "inline-flex", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
                  <TextField label="" placeholder="Reason (optional)" value={rejectReason} onChange={setRejectReason} maxLength={500} />
                  <Button onClick={() => void reject(t)} disabled={busy}>Confirm reject</Button>
                  <Button onClick={() => { setRejecting(null); setRejectReason(""); }}>No</Button>
                </span>
              );
            }
            if (cancelling === t.tradeId) {
              return (
                <span>
                  Cancel proposal?{" "}
                  <Button onClick={() => void cancel(t)} disabled={busy}>Yes, cancel</Button>{" "}
                  <Button onClick={() => setCancelling(null)}>No</Button>
                </span>
              );
            }
            return (
              <span style={{ display: "inline-flex", gap: 4 }}>
                <Button primary onClick={() => void approve(t)} disabled={busy}>Approve</Button>
                <Button onClick={() => { setRejecting(t.tradeId); setCancelling(null); setRejectReason(""); setMessage(null); }} disabled={busy}>Reject</Button>
                <Button onClick={() => { setCancelling(t.tradeId); setRejecting(null); setMessage(null); }} disabled={busy}>Cancel</Button>
              </span>
            );
          }
          if (cancelling === t.tradeId) {
            return (
              <span>
                Withdraw proposal?{" "}
                <Button onClick={() => void cancel(t)} disabled={busy}>Yes</Button>{" "}
                <Button onClick={() => setCancelling(null)}>No</Button>
              </span>
            );
          }
          return (
            <Button onClick={() => { setCancelling(t.tradeId); setMessage(null); }}>Withdraw</Button>
          );
        }
        if (t.status !== "booked" || t.linkedTradeId || !canApprove) return null;
        if (cancelling === t.tradeId) {
          return (
            <span>
              Cancel this trade?{" "}
              <Button onClick={() => void cancel(t)} disabled={busy}>Yes, cancel</Button>{" "}
              <Button onClick={() => setCancelling(null)}>No</Button>
            </span>
          );
        }
        return (
          <span>
            <Button onClick={() => { setAmending(t); setMessage(null); }}>Amend</Button>{" "}
            <Button onClick={() => { setCancelling(t.tradeId); setMessage(null); }}>Cancel</Button>
          </span>
        );
      }
    : undefined;

  return (
    <div className="page">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
        <p className="muted" style={{ fontSize: 12, margin: 0 }}>
          Amend or cancel booked trades, or approve, reject, and cancel pending proposals. Click any row for details.
        </p>
        <Button onClick={() => openCommand("TRADE", { subpage: "CANCELLED", mode: "tab" })}>Cancelled trades</Button>
      </div>
      <div className="ui-form">
        <DateField label="Date" value={date} onChange={setDate} optional hint="Blank shows every date." />
        <SecurityPicker
          label="Ticker"
          value={security ?? null}
          onChange={setPicked}
          hint="Clear the box to show every security."
        />
        <Select label="Status" value={status} onChange={setStatus} options={STATUSES} />
      </div>
      {pendingCount > 0 && status !== "proposed" && (
        <div className="rs-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, margin: "6px 0" }}>
          <span>
            <strong>{pendingCount}</strong> pending trade proposal{pendingCount === 1 ? "" : "s"} awaiting PM sign-off.
          </span>
          <Button onClick={() => setStatus("proposed")}>Show pending ({pendingCount})</Button>
        </div>
      )}
      {!canTrade && <p>{noPermissionText("trade")}</p>}
      {amending && portfolio && (
        <div>
          <h2 className="page__subheading">Amend {amending.side} {amending.quantity} {amending.symbol}, {formatDay(amending.tradeDate)}</h2>
          <TradeForm
            key={amending.tradeId}
            portfolioId={portfolio.portfolioId}
            amending={amending}
            onCancel={() => setAmending(null)}
            onDone={(r, verb) => {
              setAmending(null);
              setMessage({ kind: "success", text: confirmationText(verb, r.trade, r.position) });
              refreshAll();
            }}
          />
        </div>
      )}
      <FormMessage kind={message?.kind ?? "info"}>{message?.text ?? ""}</FormMessage>
      {error && !data ? (
        <ErrorState message="Could not load trades." details={error.message} onRetry={refreshAll} />
      ) : !data ? (
        <LoadingRows />
      ) : visibleTrades.length === 0 ? (
        <EmptyState>No trades match. Clear a filter or propose one with TRADE.</EmptyState>
      ) : (
        <TradeGrid label="Blotter" trades={visibleTrades} actions={actions} />
      )}
    </div>
  );
}
