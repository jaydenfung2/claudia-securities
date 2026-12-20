import { add, formatDecimal, mul, parseDecimal, sub, ZERO, type Decimal } from "@shared/decimal";
import { formatDay } from "@shared/format";
import { Amount, type Column, type SortState, type TotalsRow } from "@shared/ui";
import type { FxRate, NoQuoteReason, Position, Quote } from "@shared/api";

/** Quantity times average cost, exact, in the security's currency. */
export function costOf(p: Pick<Position, "quantity" | "avgCost">): Decimal {
  return mul(parseDecimal(p.quantity), parseDecimal(p.avgCost));
}

const text = (d: Decimal): string => formatDecimal(d);

export function sortFromOption(value: string | undefined): SortState {
  switch (value) {
    case "qty":
      return { key: "quantity", dir: "desc" };
    case "cost":
      return { key: "cost", dir: "desc" };
    case "pnl":
      return { key: "realisedPnl", dir: "desc" };
    case "value":
      return { key: "mktValueGbp", dir: "desc" };
    case "upnl":
      return { key: "upnlGbp", dir: "desc" };
    default:
      return { key: "symbol", dir: "asc" };
  }
}

export const holdingColumns: Column<Position>[] = [
  { key: "symbol", header: "Symbol", render: (p) => p.symbol, sortValue: (p) => p.symbol },
  { key: "exchange", header: "Exchange", render: (p) => p.exchange, sortValue: (p) => p.exchange },
  { key: "name", header: "Name", render: (p) => p.name, sortValue: (p) => p.name },
  { key: "currency", header: "Ccy", render: (p) => p.currency, sortValue: (p) => p.currency },
  { key: "quantity", header: "Quantity", numeric: true, render: (p) => <Amount kind="qty" value={p.quantity} />, sortValue: (p) => Number(p.quantity) },
  { key: "avgCost", header: "Avg cost", numeric: true, render: (p) => <Amount kind="price" value={p.avgCost} />, sortValue: (p) => Number(p.avgCost) },
  { key: "cost", header: "Cost", numeric: true, render: (p) => <Amount kind="money" value={text(costOf(p))} />, sortValue: (p) => Number(text(costOf(p))) },
  { key: "realisedPnl", header: "Realised P&L", numeric: true, render: (p) => <Amount kind="money" value={p.realisedPnl} signed colour />, sortValue: (p) => Number(p.realisedPnl) },
];

/** One totals row per currency (no FX yet). Cost is the key total. */
export function totalsByCurrency(rows: Position[]): TotalsRow[] {
  const sums = new Map<string, { cost: Decimal; pnl: Decimal }>();
  for (const p of rows) {
    const s = sums.get(p.currency) ?? { cost: ZERO, pnl: ZERO };
    sums.set(p.currency, { cost: add(s.cost, costOf(p)), pnl: add(s.pnl, parseDecimal(p.realisedPnl)) });
  }
  return [...sums.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([ccy, s]) => ({
      key: ccy,
      accent: ["cost"],
      cells: {
        symbol: `Total ${ccy}`,
        currency: ccy,
        cost: <Amount kind="money" value={text(s.cost)} />,
        realisedPnl: <Amount kind="money" value={text(s.pnl)} signed colour />,
      },
    }));
}

/** What the price store knows about the holdings on screen. */
export interface PriceView {
  quotes: Record<string, Quote>;
  missing: Record<string, NoQuoteReason>;
  fx: Record<string, FxRate>;
  /** True once the first answer (or failure) has arrived, so "no price yet" is not shown as a gap. */
  loaded: boolean;
}

export interface Valuation {
  quote: Quote | null;
  /** Why there is no quote. */
  reason: NoQuoteReason | "pending" | null;
  /** Quantity times price, in the security's currency (pence for GBX). */
  mktLocal: Decimal | null;
  /** (price - avg cost) times signed quantity, in the security's currency. */
  upnlLocal: Decimal | null;
  mktGbp: Decimal | null;
  upnlGbp: Decimal | null;
}

export function valuate(p: Position, view: PriceView): Valuation {
  const quote = view.quotes[p.securityId] ?? null;
  if (!quote) return { quote: null, reason: view.missing[p.securityId] ?? "pending", mktLocal: null, upnlLocal: null, mktGbp: null, upnlGbp: null };
  const qty = parseDecimal(p.quantity);
  const price = parseDecimal(quote.price);
  const mktLocal = mul(qty, price);
  const upnlLocal = mul(sub(price, parseDecimal(p.avgCost)), qty);
  const fx = view.fx[p.currency];
  const rate = fx ? parseDecimal(fx.rate) : null;
  return {
    quote,
    reason: null,
    mktLocal,
    upnlLocal,
    mktGbp: rate ? mul(mktLocal, rate) : null,
    upnlGbp: rate ? mul(upnlLocal, rate) : null,
  };
}

export const REASON_TEXT: Record<NoQuoteReason | "pending", (symbol: string) => string> = {
  not_covered: (s) => `No live price on the free plan. Type a close with SEC ${s} PRICE.`,
  no_key: () => "No price key set. Add TWELVE_DATA_API_KEY to .dev.vars.",
  budget: () => "Daily price limit used up. Try again later.",
  provider_error: () => "The price provider has no price for this security.",
  pending: () => "Price not loaded yet.",
};

const dash = (title: string) => (
  <span className="muted" title={title}>
    –
  </span>
);

const num = (d: Decimal | null): number | null => (d ? Number(formatDecimal(d)) : null);

/** Holding columns plus price, market value and unrealised P&L. */
export function pricedColumns(view: PriceView): Column<Position>[] {
  const val = (p: Position) => valuate(p, view);
  const money = (d: Decimal | null, p: Position, signed = false) => {
    const v = val(p);
    if (!d) return dash(v.quote ? "No exchange rate to GBP." : REASON_TEXT[v.reason ?? "pending"](p.symbol));
    return (
      <span className={v.quote?.stale ? "stale" : undefined}>
        <Amount kind="money" value={formatDecimal(d)} signed={signed} colour={signed} />
      </span>
    );
  };
  const [head, tail] = [holdingColumns.slice(0, 6), holdingColumns.slice(6)];
  return [
    ...head,
    {
      key: "price",
      header: "Price",
      numeric: true,
      render: (p) => {
        const v = val(p);
        if (!v.quote) return dash(REASON_TEXT[v.reason ?? "pending"](p.symbol));
        return (
          <span className={v.quote.stale ? "stale" : undefined}>
            <Amount kind="price" value={v.quote.price} />
            {v.quote.source === "manual" && (
              <span className="muted" title={`Typed-in close, ${formatDay(v.quote.asOf.slice(0, 10))}`}>
                {" "}M
              </span>
            )}
          </span>
        );
      },
      sortValue: (p) => {
        const q = val(p).quote;
        return q ? Number(q.price) : null;
      },
    },
    { key: "mktValue", header: "Mkt value", numeric: true, render: (p) => money(val(p).mktLocal, p), sortValue: (p) => num(val(p).mktLocal) },
    { key: "upnl", header: "Unrealised P&L", numeric: true, render: (p) => money(val(p).upnlLocal, p, true), sortValue: (p) => num(val(p).upnlLocal) },
    { key: "mktValueGbp", header: "Mkt value GBP", numeric: true, render: (p) => money(val(p).mktGbp, p), sortValue: (p) => num(val(p).mktGbp) },
    { key: "upnlGbp", header: "Unrealised GBP", numeric: true, render: (p) => money(val(p).upnlGbp, p, true), sortValue: (p) => num(val(p).upnlGbp) },
    ...tail,
  ];
}

/** Rows that cannot go into the GBP total: no price, or no rate to GBP. */
export function unpricedCount(rows: Position[], view: PriceView): number {
  return rows.filter((p) => valuate(p, view).mktGbp === null).length;
}

/**
 * Per-currency cost and realised totals, plus a final "Total GBP" row for market value and
 * unrealised P&L over the rows that have both a price and a rate. Left out when no row has.
 */
export function totalsWithPrices(rows: Position[], view: PriceView): TotalsRow[] {
  const base = totalsByCurrency(rows);
  let mkt = ZERO;
  let upnl = ZERO;
  let priced = 0;
  for (const p of rows) {
    const v = valuate(p, view);
    if (!v.mktGbp || !v.upnlGbp) continue;
    mkt = add(mkt, v.mktGbp);
    upnl = add(upnl, v.upnlGbp);
    priced += 1;
  }
  if (priced === 0) return base;
  const missing = rows.length - priced;
  const partial = missing > 0;
  const title = partial ? `Excludes ${missing} holding${missing === 1 ? "" : "s"} with no price` : undefined;
  return [
    ...base,
    {
      key: "total-gbp",
      accent: ["mktValueGbp"],
      cells: {
        symbol: (
          <span title={title}>
            Total GBP{partial ? "*" : ""}
          </span>
        ),
        mktValueGbp: <Amount kind="money" value={formatDecimal(mkt)} />,
        upnlGbp: <Amount kind="money" value={formatDecimal(upnl)} signed colour />,
      },
    },
  ];
}

/** Window status for the holdings shown: source text, age in seconds and stale flag. */
export function priceStatus(
  rows: Position[],
  view: PriceView,
  fetchedAt: string | null,
  now: number = Date.now(),
): { source: string; dataAgeSeconds: number | null; stale: boolean } {
  const shown = rows.map((p) => view.quotes[p.securityId]).filter((q): q is Quote => q !== undefined);
  if (shown.length === 0) return { source: "book · no prices", dataAgeSeconds: null, stale: false };
  const liveQuotes = shown.filter((q) => q.source === "twelvedata" || q.source === "yahoo");
  const hasTd = liveQuotes.some((q) => q.source === "twelvedata");
  const hasYahoo = liveQuotes.some((q) => q.source === "yahoo");
  const live = liveQuotes.map((q) => Date.parse(q.asOf));
  const from = live.length > 0 ? Math.min(...live) : fetchedAt ? Date.parse(fetchedAt) : now;
  const age = Math.max(0, Math.round((now - from) / 1000));
  const stale = shown.some((q) => q.stale || (q.marketOpen === true && now - Date.parse(q.asOf) > 5 * 60_000));
  const manual = shown.length - liveQuotes.length;
  const parts: string[] = [];
  if (liveQuotes.length > 0) {
    const providerLabel = hasTd && hasYahoo ? "Twelve Data + Yahoo Finance" : hasYahoo ? "Yahoo Finance" : "Twelve Data";
    parts.push(
      liveQuotes.some((q) => q.marketOpen === true)
        ? `${providerLabel} · prices up to ${Math.round(age / 60)} min old`
        : `${providerLabel} · last close`,
    );
  }
  if (manual > 0) parts.push("typed-in closes");
  return { source: parts.join(" + "), dataAgeSeconds: live.length > 0 ? age : null, stale };
}

/** Line under the table when the GBP total leaves holdings out. */
export function partialNote(rows: Position[], view: PriceView): string | null {
  if (!view.loaded) return null;
  const priced = rows.length - unpricedCount(rows, view);
  const missing = rows.length - priced;
  if (priced === 0 || missing === 0) return null;
  return `* Excludes ${missing} holding${missing === 1 ? "" : "s"} with no price`;
}
