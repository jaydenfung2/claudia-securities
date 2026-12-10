import { useState, type FormEvent } from "react";
import { api, errorText, useApi, type DailyPrice, type ManualPriceBody } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import { cmp, parseDecimal, ZERO } from "@shared/decimal";
import { formatDay, formatTimestamp, todayUk } from "@shared/format";
import { usePrices } from "@shared/market";
import {
  Amount,
  Button,
  DataTable,
  DateField,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  NumberField,
  Select,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import type { Security } from "../types";

const columns: Column<DailyPrice>[] = [
  { key: "date", header: "Date", render: (r) => formatDay(r.date), sortValue: (r) => r.date },
  { key: "close", header: "Close", numeric: true, render: (r) => <Amount kind="price" value={r.close} />, sortValue: (r) => Number(r.close) },
  { key: "source", header: "Source", render: (r) => r.source, sortValue: (r) => r.source },
];

/** Validation message for a typed close, or null when it is fine. */
export function priceProblem(date: string, close: string, today: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "Enter a date.";
  if (date > today) return "The date cannot be in the future.";
  let value;
  try {
    value = parseDecimal(close);
  } catch {
    return "Enter the close as a positive number.";
  }
  if (cmp(value, ZERO) <= 0) return "Enter the close as a positive number.";
  return null;
}

function PriceBody({ security }: { security: Security }) {
  const canWrite = useHasRole("trade");
  const history = useApi<DailyPrice[]>(`/api/market/prices/${encodeURIComponent(security.securityId)}?limit=90`);
  const prices = usePrices([security.securityId]);
  const [date, setDate] = useState(todayUk());
  const [close, setClose] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  useWindowStatus({ source: "prices", rows: history.data?.length ?? null, updatedAt: history.updatedAt });

  const quote = prices.quotes[security.securityId];
  const closeLabel = security.currency === "GBX" ? "Close (GBX, pence)" : `Close (${security.currency})`;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const problem = priceProblem(date, close, todayUk());
    if (problem) return setMessage({ kind: "error", text: problem });
    setBusy(true);
    try {
      const body: ManualPriceBody = { close };
      await api.put<DailyPrice>(`/api/market/prices/${encodeURIComponent(security.securityId)}/${date}`, body);
      setMessage({ kind: "success", text: `Saved ${security.symbol} close for ${formatDay(date)}.` });
      setClose("");
      history.reload();
      prices.refresh();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <p>
        {quote ? (
          <>
            Latest price <Amount kind="price" value={quote.price} /> {quote.currency},{" "}
            {quote.source === "manual" ? `typed-in close, ${formatDay(quote.asOf.slice(0, 10))}` : `Twelve Data, ${formatTimestamp(quote.asOf)}`}
            {quote.stale ? " (old)" : ""}
          </>
        ) : (
          <span className="muted">{prices.loaded ? "No latest price." : "Loading the latest price."}</span>
        )}
      </p>
      {canWrite ? (
        <form className="ui-form" noValidate onSubmit={(e) => void submit(e)}>
          <DateField label="Date" value={date} onChange={setDate} max={todayUk()} />
          <NumberField label={closeLabel} value={close} onChange={setClose} autoFocus />
          <div className="ui-form-actions">
            <Button type="submit" primary disabled={busy}>Save close</Button>
          </div>
          <FormMessage kind={message?.kind ?? "info"}>{message?.text ?? ""}</FormMessage>
        </form>
      ) : (
        <p className="muted">{noPermissionText("trade")}</p>
      )}
      <h2 className="page__subheading">Closing prices</h2>
      {history.error && !history.data ? (
        <ErrorState message="Could not load prices." details={history.error.message} onRetry={history.reload} />
      ) : !history.data ? (
        <LoadingRows rows={4} />
      ) : history.data.length === 0 ? (
        <EmptyState>No closing prices for {security.symbol} yet.</EmptyState>
      ) : (
        <DataTable label={`Closing prices for ${security.symbol}`} columns={columns} rows={history.data} rowKey={(r) => r.date} />
      )}
    </div>
  );
}

export default function Price({ ticker }: FeaturePageProps) {
  const { data, updatedAt, loading, error, reload } = useApi<Security[]>(
    ticker ? `/api/securities/resolve/${encodeURIComponent(ticker)}` : null,
  );
  const [chosen, setChosen] = useState<string | null>(null);
  useWindowStatus({ source: "securities", rows: data?.length ?? null, updatedAt });

  if (!ticker) return <EmptyState>Type SEC &lt;SYMBOL&gt; PRICE.</EmptyState>;
  if (loading && !data) return <LoadingRows rows={6} />;
  if (error?.status === 404) return <EmptyState>No security {ticker}. Add it with SEC ADD.</EmptyState>;
  if (error && !data) return <ErrorState message="Could not load this security." details={error.message} onRetry={reload} />;
  if (!data || data.length === 0) return <EmptyState>No security {ticker}. Add it with SEC ADD.</EmptyState>;

  const picked = data.find((s) => s.securityId === chosen) ?? data.find((s) => s.active) ?? data[0];
  if (!picked) return null;
  return (
    <>
      {data.length > 1 && (
        <div className="page">
          <div className="ui-form">
            <Select
              label="Exchange"
              value={picked.securityId}
              onChange={setChosen}
              options={data.map((s) => ({ value: s.securityId, label: `${s.symbol} ${s.exchange}` }))}
            />
          </div>
        </div>
      )}
      <PriceBody key={picked.securityId} security={picked} />
    </>
  );
}
