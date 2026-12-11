import { useMemo } from "react";
import { priceKeyOf, useApi, type FaPeriod, type FundamentalsResponse, type Listing } from "@shared/api";
import { formatDay } from "@shared/format";
import { usePrices } from "@shared/market";
import { Button, DataTable, EmptyState, ErrorState, LoadingRows, useSetOptions, useWindowStatus, type Column } from "@shared/ui";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { dec } from "../calc";
import {
  currenciesMatch,
  fmtCap,
  fmtMultiple,
  fmtPct,
  fmtValue,
  ratiosFor,
  RATIO_ROWS,
  statementRows,
  SUM_ROWS,
  ttmOf,
  valuationOf,
  VIEWS,
  type FaView,
  type Row,
  type Vals,
} from "../fa";
import { ListingGate } from "./ListingGate";

const DERIVED_TITLE = "Derived as full year minus first nine months";

/** Reads the window options, falling back to the defaults for anything invalid. */
export function readFaOptions(o: Record<string, string>) {
  const view = VIEWS.find((v) => v === (o["view"] ?? "").toUpperCase()) ?? "SUM";
  const period = (o["period"] ?? "").toUpperCase() === "Q" ? "Q" : "A";
  const years = o["years"] === "10" ? 10 : 5;
  return { view, period, years } as const;
}

/** The message for a response that has no usable data, or null when there is data to show. */
export function noDataMessage(r: FundamentalsResponse): string | null {
  if (r.reason === "not_us") return "Financials are for US filers only for now.";
  if (r.reason === "no_filer") return "No SEC filer found for this ticker.";
  if (r.annual.length === 0 && r.quarterly.length === 0) {
    return r.reason === "sec_error" ? "Could not reach the SEC. Try again later." : "No company financials for this security.";
  }
  return null;
}

interface Cell {
  label: string;
  values: Vals;
  derived: string[];
  ttm?: boolean;
}

type TableRow = { key: string; label: string; tag?: string; cells: (string | { text: string; derived: boolean })[] };

function Toggle<T extends string>({ label, value, items, onPick }: { label: string; value: T; items: { v: T; text: string }[]; onPick: (v: T) => void }) {
  return (
    <div className="sec-group" role="group" aria-label={label}>
      <span className="sec-group__label">{label}</span>
      {items.map((i) => (
        <Button key={i.v} className={i.v === value ? "sec-on" : ""} aria-pressed={i.v === value} onClick={() => onPick(i.v)}>
          {i.text}
        </Button>
      ))}
    </div>
  );
}

function Valuation({ listing, r }: { listing: Listing; r: FundamentalsResponse }) {
  const key = priceKeyOf(listing);
  const prices = usePrices([key]);
  const quote = prices.quotes[key];
  const price = quote && currenciesMatch(quote.currency, r.currency) ? (dec(quote.price) ? Number(quote.price) : null) : null;
  const v = valuationOf(r, price);
  const cells: [string, string][] = [
    ["Price", price === null ? "n/a" : `${price.toFixed(2)} ${quote?.currency ?? ""}`.trim()],
    ["Market cap", fmtCap(v.marketCap)],
    ["P/E", fmtMultiple(v.pe)],
    ["P/B", fmtMultiple(v.pb)],
    ["EV/Sales", fmtMultiple(v.evSales)],
    ["Dividend yield", fmtPct(v.dividendYield)],
    ["FCF yield", fmtPct(v.fcfYield)],
  ];
  return (
    <div className="sec-strip" aria-label="Valuation">
      {cells.map(([l, t]) => (
        <div key={l} className="sec-cell">
          <span className="sec-cell__label">{l}</span>
          <span className="sec-cell__value">{t}</span>
        </div>
      ))}
    </div>
  );
}

function buildRows(rows: Row[], cells: Cell[], tags: FundamentalsResponse["tags"]): TableRow[] {
  return rows.map((row) => ({
    key: row.id,
    label: row.label,
    ...(row.line && tags[row.line] ? { tag: tags[row.line] as string } : {}),
    cells: cells.map((c) => {
      const text = fmtValue(row.get(c.values), row.fmt);
      return row.line && c.derived.includes(row.line) ? { text, derived: true } : text;
    }),
  }));
}

function FaBody({ listing, options }: { listing: Listing; options: Record<string, string> }) {
  const opt = readFaOptions(options);
  const setOptions = useSetOptions();
  const fa = useApi<FundamentalsResponse>(`/api/fundamentals/${encodeURIComponent(listing.listingId)}`);
  const r = fa.data;
  const latest = r?.latestFiling ?? null;

  useWindowStatus({
    source: latest ? `SEC filings, latest ${latest.form} filed ${formatDay(latest.filed)}` : "SEC filings",
    rows: null,
    updatedAt: r?.builtAt ?? null,
    stale: r?.stale ?? false,
  });

  const series: FaPeriod[] = useMemo(() => (r ? (opt.period === "Q" ? r.quarterly : r.annual) : []), [r, opt.period]);
  const shown = useMemo(() => series.slice(opt.period === "Q" ? -12 : -opt.years), [series, opt.period, opt.years]);

  const controls = (
    <div className="sec-controls">
      <Toggle<FaView> label="View" value={opt.view} items={VIEWS.map((v) => ({ v, text: v }))} onPick={(v) => setOptions({ view: v })} />
      <Toggle label="Period" value={opt.period} items={[{ v: "A", text: "Annual" }, { v: "Q", text: "Quarterly" }]} onPick={(v) => setOptions({ period: v })} />
      {opt.period === "A" && (
        <Toggle label="Years" value={String(opt.years)} items={[{ v: "5", text: "5" }, { v: "10", text: "10" }]} onPick={(v) => setOptions({ years: v })} />
      )}
    </div>
  );

  let body;
  const message = r ? noDataMessage(r) : null;
  if (fa.loading && !r) body = <LoadingRows rows={8} />;
  else if (fa.error && !r) body = <ErrorState message="Could not load the financials." details={fa.error.message} onRetry={fa.reload} />;
  else if (!r) body = <LoadingRows rows={8} />;
  else if (message) body = <EmptyState>{message}</EmptyState>;
  else if (shown.length === 0) {
    body = <EmptyState>{opt.period === "Q" ? "Annual only. This company has no quarterly figures." : "No annual figures yet."}</EmptyState>;
  } else {
    const cells: Cell[] = shown.map((p) => ({ label: p.label, values: p.values, derived: p.derived ?? [] }));
    let table: TableRow[];
    if (opt.view === "RATIO") {
      const lag = opt.period === "Q" ? 4 : 1;
      const cols = ratiosFor(series, lag).slice(-shown.length);
      table = RATIO_ROWS.map((label, i) => ({ key: label, label, cells: cols.map((c) => fmtPct(c.values[i] ?? null)) }));
    } else {
      const ttm = opt.view === "SUM" && opt.period === "A" ? ttmOf(r.quarterly) : null;
      if (ttm) cells.push({ label: "TTM", values: ttm, derived: [], ttm: true });
      const rows = opt.view === "SUM" ? SUM_ROWS : statementRows(opt.view);
      table = buildRows(rows, cells, r.tags);
    }
    const labels = opt.view === "RATIO" ? shown.map((p) => p.label) : cells.map((c) => c.label);
    const columns: Column<TableRow>[] = [
      {
        key: "line",
        header: "Line",
        render: (row) => <span title={row.tag ?? undefined}>{row.label}</span>,
      },
      ...labels.map((label, i): Column<TableRow> => ({
        key: `c${i}`,
        header: label,
        numeric: true,
        render: (row) => {
          const c = row.cells[i];
          if (c === undefined) return null;
          if (typeof c === "string") return c === "n/a" ? <span className="muted">n/a</span> : c;
          return (
            <span title={DERIVED_TITLE}>
              {c.text}
              <sup className="sec-derived" aria-label="Derived">*</sup>
            </span>
          );
        },
      })),
    ];
    const currency = r.currency ?? "USD";
    body = (
      <>
        {opt.view === "RATIO" ? null : (
          <p className="sec-note">
            {currency} in millions, per share values in {currency}. {opt.period === "A" ? "TTM is the last four quarters." : ""}
          </p>
        )}
        <DataTable label={`Financials for ${listing.symbol}`} columns={columns} rows={table} rowKey={(row) => row.key} />
        {r.annual.length > 0 && r.quarterly.length === 0 && <p className="sec-note">Annual only.</p>}
      </>
    );
  }

  return (
    <div className="page">
      <h2 className="page__subheading">{r?.entityName ?? listing.name} financials</h2>
      {controls}
      {r && !message && <Valuation listing={listing} r={r} />}
      {body}
      {r?.stale && !message && <p className="sec-note">Showing an older copy of the filings data.</p>}
      {r?.reason === "sec_error" && !message && <p className="sec-note">Could not reach the SEC. Showing the last copy we have.</p>}
    </div>
  );
}

export default function Fa({ ticker, options }: FeaturePageProps) {
  return (
    <ListingGate ticker={ticker} usage="SEC <SYMBOL> FA">
      {(listing) => <FaBody listing={listing} options={options} />}
    </ListingGate>
  );
}
