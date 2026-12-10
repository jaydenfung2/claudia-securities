import { useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { api, errorText, useApi, usePortfolio, type Trade, type TradeResult } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import { formatDay } from "@shared/format";
import { Button, DateField, EmptyState, ErrorState, FormMessage, LoadingRows, SecurityPicker, Select, useWindowStatus } from "@shared/ui";
import type { SecurityHit } from "@shell/commandBar/tickerLookup";
import { confirmationText, TradeForm } from "../TradeForm";
import { TradeGrid } from "../TradeGrid";
import { usePresetSecurity } from "../usePresetSecurity";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = [
  { value: "", label: "all" },
  { value: "booked", label: "booked" },
  { value: "cancelled", label: "cancelled" },
  { value: "amended", label: "amended" },
];

export default function Blotter({ ticker, options }: FeaturePageProps) {
  const canTrade = useHasRole("trade");
  const { portfolio, error: pError, retry } = usePortfolio();
  const preset = usePresetSecurity(ticker);
  const asked = options["date"];
  const [date, setDate] = useState(asked && DAY_RE.test(asked) ? asked : "");
  const [picked, setPicked] = useState<SecurityHit | null | undefined>(undefined);
  const [status, setStatus] = useState("");
  const [amending, setAmending] = useState<Trade | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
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
  useWindowStatus({ source: "book", rows: data?.length ?? null, updatedAt });

  const cancel = async (t: Trade) => {
    if (!base || busy) return;
    setBusy(true);
    try {
      const r = await api.post<TradeResult>(`${base}/${encodeURIComponent(t.tradeId)}/cancel`, { version: t.version });
      setCancelling(null);
      setMessage({ kind: "success", text: `Cancelled ${r.trade.side} ${r.trade.quantity} ${r.trade.symbol}. Position now ${r.position.quantity}.` });
      reload();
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
        if (t.status !== "booked") return null;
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
              reload();
            }}
          />
        </div>
      )}
      <FormMessage kind={message?.kind ?? "info"}>{message?.text ?? ""}</FormMessage>
      {error && !data ? (
        <ErrorState message="Could not load trades." details={error.message} onRetry={reload} />
      ) : !data ? (
        <LoadingRows />
      ) : data.length === 0 ? (
        <EmptyState>No trades match. Clear a filter or book one with TRADE.</EmptyState>
      ) : (
        <TradeGrid label="Blotter" trades={data} actions={actions} />
      )}
    </div>
  );
}
