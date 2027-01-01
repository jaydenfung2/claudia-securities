import { useMemo, useState, type FormEvent } from "react";
import { api, errorText, priceKeyOf, type DailyPrice, type Listing, type ManualPriceBody } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import { cmp, parseDecimal, ZERO } from "@shared/decimal";
import { formatDay, todayUk } from "@shared/format";
import { aggregateBars, useHistory, usePrices } from "@shared/market";
import {
  Button,
  DataTable,
  DateField,
  DateRangeInputs,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  NumberField,
  useSetOptions,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { QuoteStrip } from "../QuoteStrip";
import { fmtPx, signedPct } from "../calc";
import { useGbp } from "../gbp";
import { ListingGate } from "./ListingGate";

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

/** How far a typed close is from the previous close, in whole percent, when it is over `limit` percent. */
export function farFromLast(close: string, previous: number | null, limit = 15): number | null {
  const c = Number(close);
  if (previous === null || previous <= 0 || !Number.isFinite(c)) return null;
  const pct = (Math.abs(c - previous) / previous) * 100;
  return pct > limit ? Math.round(pct) : null;
}

export interface CloseRow {
  date: string;
  close: number;
  change: number | null;
  changePct: number | null;
  gbp: number | null;
  source: string;
}

const DAYS = [30, 90, 250, 1000] as const;
const PERIODS = { D: "1D", W: "1W", M: "1M" } as const;

export function readPriceOptions(o: Record<string, string>) {
  const days = DAYS.find((d) => String(d) === o["days"]) ?? 30;
  const p = (o["period"] ?? "").toUpperCase();
  const period: keyof typeof PERIODS = p === "W" || p === "M" ? p : "D";
  return { days, period };
}

const plain = (n: number): string => String(Number(n.toFixed(4)));

/** The visible table as tab-separated text for a spreadsheet. */
export function buildTsv(rows: CloseRow[], withGbp: boolean): string {
  const head = ["Date", "Close", "Change", "Change %", ...(withGbp ? ["GBP"] : []), "Source"];
  const lines = rows.map((r) =>
    [
      r.date,
      plain(r.close),
      r.change === null ? "" : plain(r.change),
      r.changePct === null ? "" : r.changePct.toFixed(2),
      ...(withGbp ? [r.gbp === null ? "" : plain(r.gbp)] : []),
      r.source,
    ].join("\t"),
  );
  return [head.join("\t"), ...lines].join("\n");
}

function Delta({ n, text }: { n: number | null; text: string }) {
  if (n === null) return <span className="muted">-</span>;
  return <span className={n < 0 ? "down" : n > 0 ? "up" : undefined}>{text}</span>;
}

function PriceBody({ listing, options }: { listing: Listing; options: Record<string, string> }) {
  const opt = readPriceOptions(options);
  const setOptions = useSetOptions();
  const optFrom = /^\d{4}-\d{2}-\d{2}$/.test(options["from"] ?? "") ? options["from"]! : "";
  const optTo = /^\d{4}-\d{2}-\d{2}$/.test(options["to"] ?? "") ? options["to"]! : "";
  const hasCustomDates = Boolean(optFrom || optTo);
  const canWrite = useHasRole("trade");
  const key = priceKeyOf(listing);
  const history = useHistory(listing.listingId);
  const prices = usePrices([key]);
  const quote = prices.quotes[key];
  const gbp = useGbp(listing.currency, true);
  const withGbp = gbp.supported && listing.currency !== "GBP";
  const [date, setDate] = useState(todayUk());
  const [close, setClose] = useState("");
  const [warned, setWarned] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const source = history.data?.source ?? null;
  const all = history.data?.bars ?? [];

  const rows = useMemo<CloseRow[]>(() => {
    const agg = aggregateBars(all, PERIODS[opt.period]);
    const lo = optFrom && optTo ? (optFrom <= optTo ? optFrom : optTo) : optFrom;
    const hi = optFrom && optTo ? (optFrom <= optTo ? optTo : optFrom) : optTo;
    // `days` is the number of rows shown, so W and M look back that many weeks or months.
    const from = Math.max(0, agg.length - opt.days);
    const out: CloseRow[] = [];
    agg.forEach((b, i) => {
      if (hasCustomDates) {
        if (lo && b.date < lo) return;
        if (hi && b.date > hi) return;
      } else if (i < from) {
        return;
      }
      const prev = agg[i - 1];
      const change = prev ? b.close - prev.close : null;
      out.push({
        date: b.date,
        close: b.close,
        change,
        changePct: prev && prev.close !== 0 && change !== null ? (change / prev.close) * 100 : null,
        gbp: withGbp ? gbp.value(b.close, b.date) : null,
        source: source ?? "",
      });
    });
    return out.reverse();
  }, [all, opt.days, opt.period, hasCustomDates, optFrom, optTo, source, withGbp, gbp]);

  useWindowStatus({
    source:
      source === "manual"
        ? "typed-in closes"
        : source === "yahoo"
          ? "Yahoo Finance daily closes"
          : source === "twelvedata"
            ? "Twelve Data daily closes"
            : "provider",
    rows: history.data ? rows.length : null,
    updatedAt: history.data?.fetchedAt ?? null,
    stale: history.data?.stale ?? false,
  });

  const isManual = history.data ? history.data.source === "manual" : quote?.source === "manual";
  const showForm = listing.securityId !== null && isManual;

  const previousFor = (d: string): number | null => {
    const before = [...all].reverse().find((b) => b.date < d);
    return before ? before.close : (all[all.length - 1]?.close ?? null);
  };
  const formKey = `${date}|${close}`;
  const away = farFromLast(close, previousFor(date));
  const warning =
    warned === formKey && away !== null
      ? `This is ${away}% away from the last close. ${listing.currency === "GBX" ? "Check it is in pence." : "Check the number."}`
      : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !listing.securityId) return;
    const problem = priceProblem(date, close, todayUk());
    if (problem) return setMessage({ kind: "error", text: problem });
    if (away !== null && warned !== formKey) {
      setMessage(null);
      setWarned(formKey);
      return;
    }
    setBusy(true);
    try {
      const body: ManualPriceBody = { close };
      await api.put<DailyPrice>(`/api/market/prices/${encodeURIComponent(listing.securityId)}/${date}`, body);
      setMessage({ kind: "success", text: `Saved ${listing.symbol} close for ${formatDay(date)}.` });
      setClose("");
      setWarned(null);
      history.reload();
      prices.refresh();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    const text = buildTsv(rows, withGbp);
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(text);
      setCopied(`Copied ${rows.length} rows.`);
    } catch {
      setCopied("Copy is not available in this browser.");
    }
  };

  const columns: Column<CloseRow>[] = [
    { key: "date", header: "Date", render: (r) => formatDay(r.date), sortValue: (r) => r.date },
    { key: "close", header: "Close", numeric: true, render: (r) => fmtPx(r.close), sortValue: (r) => r.close },
    { key: "change", header: "Change", numeric: true, render: (r) => <Delta n={r.change} text={r.change === null ? "" : `${r.change > 0 ? "+" : ""}${fmtPx(r.change)}`} />, sortValue: (r) => r.change },
    { key: "pct", header: "Change %", numeric: true, render: (r) => <Delta n={r.changePct} text={r.changePct === null ? "" : signedPct(r.changePct, 2)} />, sortValue: (r) => r.changePct },
    ...(withGbp
      ? [{ key: "gbp", header: "GBP", numeric: true, render: (r: CloseRow) => (r.gbp === null ? "" : fmtPx(r.gbp)), sortValue: (r: CloseRow) => r.gbp }]
      : []),
    { key: "source", header: "Source", render: (r) => r.source, sortValue: (r) => r.source },
  ];

  const closeLabel = listing.currency === "GBX" ? "Close (GBX, pence)" : `Close (${listing.currency})`;

  let table;
  if (history.error && !history.data) {
    table = <ErrorState message="Could not load prices." details={history.error.message} onRetry={history.reload} />;
  } else if (!history.data) table = <LoadingRows rows={4} />;
  else if (rows.length === 0) table = <EmptyState>No closing prices for {listing.symbol} yet.</EmptyState>;
  else table = <DataTable label={`Closing prices for ${listing.symbol}`} columns={columns} rows={rows} rowKey={(r) => r.date} />;

  return (
    <div className="page">
      <QuoteStrip listing={listing} quote={quote} missing={prices.missing[key]} loaded={prices.loaded || prices.error !== null} full />
      {history.data?.reason === "budget" && <p className="sec-note">Provider limit reached, so stored closes may be missing for now.</p>}
      <h2 className="page__subheading">Closing prices</h2>
      <div className="sec-actions">
        <Button onClick={() => { history.reload(); prices.refresh(); }}>Refresh</Button>
        <Button onClick={() => void copy()} disabled={rows.length === 0}>Copy</Button>
        <DateRangeInputs
          label="Dates"
          ariaLabelPrefix="Prices"
          from={optFrom}
          to={optTo}
          active={hasCustomDates}
          max={todayUk()}
          onChange={(from, to) => setOptions({ from: from || null, to: to || null })}
          onClear={() => setOptions({ from: null, to: null })}
        />
        {copied && <span className="muted" role="status">{copied}</span>}
      </div>
      {table}
      {showForm &&
        (canWrite ? (
          <form className="ui-form" noValidate onSubmit={(e) => void submit(e)}>
            <DateField label="Date" value={date} onChange={setDate} max={todayUk()} />
            <NumberField label={closeLabel} value={close} onChange={setClose} autoFocus />
            <div className="ui-form-actions">
              <Button type="submit" primary disabled={busy}>{warning ? "Save anyway" : "Save close"}</Button>
            </div>
            {warning && <p className="sec-warn" role="status">{warning}</p>}
            <FormMessage kind={message?.kind ?? "info"}>{message?.text ?? ""}</FormMessage>
          </form>
        ) : (
          <p className="muted">{noPermissionText("trade")}</p>
        ))}
    </div>
  );
}

export default function Price({ ticker, options }: FeaturePageProps) {
  return (
    <ListingGate ticker={ticker} usage="SEC <SYMBOL> PRICE">
      {(listing) => <PriceBody listing={listing} options={options} />}
    </ListingGate>
  );
}
