import { useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { api, errorText, useApi, usePortfolio, type Trade, type TradeResult, type TradeSide } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import { formatDay, todayUk } from "@shared/format";
import { Button, EmptyState, ErrorState, FormMessage, LoadingRows, TextField, useOpenCommand, useWindowStatus } from "@shared/ui";
import { confirmationText, TradeForm } from "../TradeForm";
import { TradeGrid } from "../TradeGrid";
import { usePresetSecurity } from "../usePresetSecurity";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_SIDES = new Set<TradeSide>(["buy", "sell", "short", "cover"]);

export default function Book({ ticker, options }: FeaturePageProps) {
  const canTrade = useHasRole("trade");
  const canApprove = useHasRole("pm");
  const openCommand = useOpenCommand();
  const { portfolio, error: pError, retry } = usePortfolio();
  const preset = usePresetSecurity(ticker);
  const asked = options["date"];
  const day = asked && DAY_RE.test(asked) ? asked : todayUk();
  const rawSide = options["side"]?.toLowerCase() as TradeSide | undefined;
  const presetSide = rawSide && VALID_SIDES.has(rawSide) ? rawSide : undefined;
  const presetQty = options["qty"] && Number(options["qty"]) > 0 ? options["qty"] : undefined;
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const base = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}/trades` : null;
  const { data, updatedAt, error, reload } = useApi<Trade[]>(base ? `${base}?date=${day}&limit=200` : null);
  const pendingRes = useApi<Trade[]>(base ? `${base}?status=proposed&limit=200` : null);
  const visibleTrades = (data ?? []).filter((t) => t.status !== "cancelled");
  useWindowStatus({ source: "book", rows: data ? visibleTrades.length : null, updatedAt });

  const refreshAll = () => {
    reload();
    pendingRes.reload();
  };

  const act = async (path: string, body: Record<string, unknown>, onOk: (r: TradeResult) => string) => {
    if (!base || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.post<TradeResult>(`${base}${path}`, body);
      setMsg({ kind: "success", text: onOk(r) });
      refreshAll();
    } catch (err) {
      setMsg({ kind: "error", text: errorText(err, { versioned: true }) });
    } finally {
      setBusy(false);
    }
  };

  const actions = canTrade
    ? (t: Trade) => {
        if (t.status === "proposed") {
          if (canApprove) {
            if (rejecting === t.tradeId) {
              return (
                <span style={{ display: "inline-flex", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
                  <TextField
                    label=""
                    placeholder="Reason (optional)"
                    value={rejectReason}
                    onChange={setRejectReason}
                    maxLength={500}
                    autoFocus
                  />
                  <Button
                    disabled={busy}
                    onClick={() => {
                      const body: Record<string, unknown> = { version: t.version };
                      if (rejectReason.trim()) body["reason"] = rejectReason.trim();
                      void act(`/${encodeURIComponent(t.tradeId)}/reject`, body, (r) => {
                        setRejecting(null);
                        setRejectReason("");
                        return `Rejected ${r.trade.side} ${r.trade.quantity} ${r.trade.symbol}.`;
                      });
                    }}
                  >
                    Confirm reject
                  </Button>
                  <Button
                    onClick={() => {
                      setRejecting(null);
                      setRejectReason("");
                    }}
                  >
                    No
                  </Button>
                </span>
              );
            }
            if (cancelling === t.tradeId) {
              return (
                <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                  <span>Cancel proposal?</span>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void act(`/${encodeURIComponent(t.tradeId)}/cancel`, { version: t.version }, (r) => {
                        setCancelling(null);
                        return `Cancelled proposal ${r.trade.side} ${r.trade.quantity} ${r.trade.symbol}.`;
                      })
                    }
                  >
                    Yes, cancel
                  </Button>
                  <Button onClick={() => setCancelling(null)}>No</Button>
                </span>
              );
            }
            return (
              <span style={{ display: "inline-flex", gap: 4 }}>
                <Button
                  primary
                  disabled={busy}
                  onClick={() => void act(`/${encodeURIComponent(t.tradeId)}/approve`, { version: t.version }, (r) => confirmationText("Approved", r.trade, r.position))}
                >
                  Approve
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => {
                    setRejecting(t.tradeId);
                    setCancelling(null);
                    setRejectReason("");
                    setMsg(null);
                  }}
                >
                  Reject
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => {
                    setCancelling(t.tradeId);
                    setRejecting(null);
                    setMsg(null);
                  }}
                >
                  Cancel
                </Button>
              </span>
            );
          }
          if (cancelling === t.tradeId) {
            return (
              <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                <span>Withdraw proposal?</span>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void act(`/${encodeURIComponent(t.tradeId)}/cancel`, { version: t.version }, (r) => {
                      setCancelling(null);
                      return `Withdrew proposal ${r.trade.side} ${r.trade.quantity} ${r.trade.symbol}.`;
                    })
                  }
                >
                  Yes
                </Button>
                <Button onClick={() => setCancelling(null)}>No</Button>
              </span>
            );
          }
          return (
            <Button
              disabled={busy}
              onClick={() => {
                setCancelling(t.tradeId);
                setMsg(null);
              }}
            >
              Withdraw
            </Button>
          );
        }
        if (t.status === "booked" && !t.linkedTradeId && canApprove) {
          if (cancelling === t.tradeId) {
            return (
              <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                <span>Cancel this trade?</span>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void act(`/${encodeURIComponent(t.tradeId)}/cancel`, { version: t.version }, (r) => {
                      setCancelling(null);
                      return `Cancelled ${r.trade.side} ${r.trade.quantity} ${r.trade.symbol}. Position now ${r.position.quantity}.`;
                    })
                  }
                >
                  Yes, cancel
                </Button>
                <Button onClick={() => setCancelling(null)}>No</Button>
              </span>
            );
          }
          return (
            <Button
              disabled={busy}
              onClick={() => {
                setCancelling(t.tradeId);
                setRejecting(null);
                setMsg(null);
              }}
            >
              Cancel
            </Button>
          );
        }
        return null;
      }
    : undefined;

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={retry} />;
  if (!portfolio) return <LoadingRows />;

  const pending = pendingRes.data ?? [];

  return (
    <div className="page">
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginBottom: 4 }}>
        <Button onClick={() => openCommand("TRADE", { subpage: "BLOTTER" })}>Blotter</Button>
        <Button onClick={() => openCommand("TRADE", { subpage: "CANCELLED" })}>Cancelled</Button>
        <Button onClick={() => openCommand("TRADE", { subpage: "SIGN" })}>
          {pending.length > 0 ? `Sign-off queue (${pending.length})` : "Sign-off queue"}
        </Button>
      </div>
      {canTrade ? (
        <TradeForm
          portfolioId={portfolio.portfolioId}
          startingCapital={portfolio.startingCapital ?? "10000"}
          baseCurrency={portfolio.baseCurrency}
          preset={preset}
          presetSide={presetSide}
          presetQty={presetQty}
          onDone={refreshAll}
        />
      ) : (
        <p>{noPermissionText("trade")}</p>
      )}
      <FormMessage kind={msg?.kind ?? "info"}>{msg?.text ?? ""}</FormMessage>
      {pending.length > 0 && (
        <>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <h2 className="page__subheading" style={{ marginBottom: 4 }}>Pending sign-off ({pending.length})</h2>
          </div>
          <TradeGrid label="Pending trade proposals" trades={pending} actions={actions} />
        </>
      )}
      <h2 className="page__subheading">
        {day === todayUk() ? "Today's trades" : "Trades"}, {formatDay(day)}
      </h2>
      {asked && !DAY_RE.test(asked) && <p className="muted">date= takes a date like 2026-12-10. Showing today.</p>}
      {error && !data ? (
        <ErrorState message="Could not load trades." details={error.message} onRetry={refreshAll} />
      ) : !data ? (
        <LoadingRows rows={4} />
      ) : visibleTrades.length === 0 ? (
        <EmptyState>No trades on {formatDay(day)}. Enter one above.</EmptyState>
      ) : (
        <TradeGrid label="Trades" trades={visibleTrades} actions={actions} />
      )}
    </div>
  );
}
