import type { ReactNode } from "react";
import type { Listing, NoQuoteReason, Quote } from "@shared/api";
import { formatDay, formatQty, formatTimestamp, todayUk } from "@shared/format";
import { Amount } from "@shared/ui";
import { changeOf, dec, weekdaysBetween } from "./calc";
import "./sec.css";

const MISSING: Record<NoQuoteReason, string> = {
  not_covered: "No price feed covers this market.",
  budget: "Provider limit reached for now, so there is no price yet.",
  provider_error: "The provider has no price for this ticker.",
  no_key: "No provider key is set, so there is no live price.",
};

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="sec-cell">
      <span className="sec-cell__label">{label}</span>
      <span className="sec-cell__value">{children}</span>
    </div>
  );
}

const money = (v: string | null | undefined) => (v ? <Amount kind="price" value={v} /> : <span className="muted">n/a</span>);

/** Position of the price inside the 52-week range, 0 to 100, or null when the range is not known. */
export function rangePosition(quote: Quote): number | null {
  const lo = dec(quote.detail?.week52Low);
  const hi = dec(quote.detail?.week52High);
  const px = dec(quote.price);
  if (!lo || !hi || !px) return null;
  const [l, h, p] = [Number(quote.detail?.week52Low), Number(quote.detail?.week52High), Number(quote.price)];
  if (!(h > l)) return null;
  return Math.max(0, Math.min(100, ((p - l) / (h - l)) * 100));
}

/** Last, change, open, high, low, volume and the 52-week bar. Shared by DES and PRICE. */
export function QuoteStrip({
  listing,
  quote,
  missing,
  loaded,
  full,
}: {
  listing: Listing;
  quote: Quote | undefined;
  missing: NoQuoteReason | undefined;
  loaded: boolean;
  /** Adds previous close, market state and source (PRICE). */
  full?: boolean;
}) {
  if (!quote) {
    return (
      <p className="muted sec-note" data-testid="quote-none">
        {missing
          ? `${MISSING[missing]}${missing === "not_covered" && listing.securityId ? ` Traders type in closes with SEC ${listing.symbol} PRICE.` : ""}`
          : loaded
            ? "No price yet."
            : "Loading the latest price."}
      </p>
    );
  }
  const ch = changeOf(quote.price, quote.previousClose);
  const d = quote.detail ?? null;
  const pos = rangePosition(quote);
  const manual = quote.source === "manual";
  const day = quote.asOf.slice(0, 10);
  const age = manual ? weekdaysBetween(day, todayUk()) : 0;
  return (
    <div>
      <div className="sec-strip" aria-label="Quote">
        <Cell label="Last">
          <Amount kind="price" value={quote.price} /> {quote.currency}
        </Cell>
        {ch && (
          <Cell label="Change">
            <Amount kind="price" value={ch.change} signed colour /> (<Amount kind="price" value={ch.pct} signed colour />%)
          </Cell>
        )}
        {d && (
          <>
            <Cell label="Open">{money(d.open)}</Cell>
            <Cell label="High">{money(d.high)}</Cell>
            <Cell label="Low">{money(d.low)}</Cell>
            <Cell label="Volume">
              {d.volume ? formatQty(d.volume) : <span className="muted">n/a</span>}
              {d.averageVolume ? <span className="muted"> vs avg {formatQty(d.averageVolume)}</span> : null}
            </Cell>
          </>
        )}
        {full && quote.previousClose && <Cell label="Prev close">{money(quote.previousClose)}</Cell>}
        {full && <Cell label="Market">{quote.marketOpen === null ? "n/a" : quote.marketOpen ? "Open" : "Closed"}</Cell>}
      </div>
      {d && pos !== null && (
        <div className="sec-range" role="img" aria-label={`52-week range ${d.week52Low} to ${d.week52High}, price at ${Math.round(pos)} percent`}>
          <span>{money(d.week52Low)}</span>
          <div className="sec-range__bar">
            <span className="sec-range__mark" data-testid="range-mark" style={{ left: `${pos}%` }} />
          </div>
          <span>{money(d.week52High)}</span>
          <span>52 weeks</span>
        </div>
      )}
      <p className={`sec-note${quote.stale ? " stale" : ""}`}>
        {manual ? `Typed-in close, ${formatDay(day)}` : `Twelve Data, ${formatTimestamp(quote.asOf)}`}
        {quote.stale ? " (old)" : ""}
        {manual && age > 2 ? <span className="stale"> Close is {age} days old.</span> : null}
      </p>
    </div>
  );
}
