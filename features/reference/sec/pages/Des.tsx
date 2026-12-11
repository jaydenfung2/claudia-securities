import { useMemo } from "react";
import { useApi, usePortfolio, type FilingsResponse, type FundamentalsResponse, type Listing, type LogoResponse, type Position, type Trade } from "@shared/api";
import { formatDay } from "@shared/format";
import { formatDecimal, mul, round, sub } from "@shared/decimal";
import { priceKeyOf } from "@shared/api";
import { usePrices } from "@shared/market";
import { useHasRole } from "@shared/auth";
import { Amount, Button, useSetSubpage, useWindowStatus } from "@shared/ui";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { QuoteStrip } from "../QuoteStrip";
import { dec } from "../calc";
import { currenciesMatch, fiscalYearEndText, fmtCap, marketCapOf } from "../fa";
import { ListingGate } from "./ListingGate";

const US_MICS = ["XNAS", "XNYS", "ARCX", "XASE", "BATS", "IEXG"];

function Logo({ listing }: { listing: Listing }) {
  const logo = useApi<LogoResponse>(`/api/market/logo/${encodeURIComponent(listing.listingId)}`);
  const url = logo.data?.url ?? null;
  return url ? (
    <img className="sec-logo" src={url} alt={`${listing.symbol} logo`} />
  ) : (
    <span className="sec-logo sec-logo--letter" aria-hidden="true">
      {listing.symbol.slice(0, 1)}
    </span>
  );
}

/** Quantity, average cost and the values worked from the price. Exported for tests. */
export function positionFigures(position: Position, price: string | null, gbpRate: string | null) {
  const qty = dec(position.quantity);
  const cost = dec(position.avgCost);
  const px = dec(price);
  if (!qty || !cost || !px) return null;
  const value = round(mul(qty, px), 2);
  const pnl = round(mul(sub(px, cost), qty), 2);
  const rate = dec(gbpRate);
  return {
    value: formatDecimal(value),
    pnl: formatDecimal(pnl),
    valueGbp: rate ? formatDecimal(round(mul(value, rate), 2)) : null,
  };
}

function OurPosition({
  listing,
  position,
  loaded,
  failed,
  trades,
  price,
  currency,
  gbpRate,
}: {
  listing: Listing;
  position: Position | null;
  loaded: boolean;
  failed: boolean;
  trades: Trade[] | null;
  price: string | null;
  currency: string | null;
  gbpRate: string | null;
}) {
  const id = listing.securityId;
  const dates = useMemo(
    () => (trades ?? []).filter((t) => t.status === "booked").map((t) => t.tradeDate).sort(),
    [trades],
  );
  const figures = position ? positionFigures(position, price, gbpRate) : null;
  if (!id) return <p className="sec-block muted">Not held</p>;
  if (failed) return <p className="sec-block muted">Could not load our position.</p>;
  if (!loaded) return <p className="sec-block muted">Loading our position.</p>;
  if (!position) {
    return (
      <div className="sec-block">
        <h2 className="page__subheading">Our position</h2>
        <p className="muted">Not held</p>
        <p className="muted">Trades are on PORT {listing.symbol} TRADES.</p>
      </div>
    );
  }
  return (
    <div className="sec-block">
      <h2 className="page__subheading">Our position</h2>
      <dl className="sec-dl">
        <dt>Quantity</dt>
        <dd><Amount kind="qty" value={position.quantity} /></dd>
        <dt>Average cost</dt>
        <dd><Amount kind="price" value={position.avgCost} /> {position.currency}</dd>
        <dt>Market value</dt>
        <dd>{figures ? <><Amount kind="money" value={figures.value} /> {currency ?? position.currency}</> : <span className="muted">no price</span>}</dd>
        <dt>Market value (GBP)</dt>
        <dd>{figures?.valueGbp ? <><Amount kind="money" value={figures.valueGbp} /> GBP</> : <span className="muted">no rate</span>}</dd>
        <dt>Unrealised P&amp;L</dt>
        <dd>{figures ? <><Amount kind="money" value={figures.pnl} signed colour /> {currency ?? position.currency}</> : <span className="muted">no price</span>}</dd>
        <dt>First trade</dt>
        <dd>{dates[0] ? formatDay(dates[0]) : <span className="muted">n/a</span>}</dd>
        <dt>Last trade</dt>
        <dd>{dates[dates.length - 1] ? formatDay(dates[dates.length - 1] ?? "") : <span className="muted">n/a</span>}</dd>
      </dl>
      <p className="muted">Trades are on PORT {listing.symbol} TRADES.</p>
    </div>
  );
}

function Company({ listing, price, priceCurrency }: { listing: Listing; price: string | null; priceCurrency: string | null }) {
  const openSubpage = useSetSubpage();
  const id = encodeURIComponent(listing.listingId);
  const filings = useApi<FilingsResponse>(`/api/fundamentals/${id}/filings`);
  const fa = useApi<FundamentalsResponse>(`/api/fundamentals/${id}`);
  const f = filings.data;
  const r = fa.data;
  const na = <span className="muted">n/a</span>;
  const wait = <span className="muted">...</span>;
  const noFiler = (f?.reason === "not_us" || f?.reason === "no_filer") && (r?.reason === "not_us" || r?.reason === "no_filer");
  const fye = fiscalYearEndText(f?.fiscalYearEnd);
  const shares = r?.sharesOutstanding ?? null;
  const px = dec(price) ? Number(price) : null;
  const cap = shares && currenciesMatch(priceCurrency, r?.currency ?? null) ? marketCapOf(px, shares.value) : null;
  const filingsLoading = filings.loading && !f;
  const factsLoading = fa.loading && !r;
  return (
    <div className="sec-block">
      <h2 className="page__subheading">Company</h2>
      {noFiler ? (
        <p className="muted">{f?.reason === "not_us" ? "No SEC company facts for this listing." : "No SEC filer found for this ticker."}</p>
      ) : (
        <dl className="sec-dl">
          <dt>Industry</dt>
          <dd>{filingsLoading ? wait : (f?.industry ?? na)}</dd>
          <dt>Fiscal year end</dt>
          <dd>{filingsLoading ? wait : (fye ?? na)}</dd>
          <dt>Shares outstanding</dt>
          <dd>
            {factsLoading ? wait : shares ? `${(shares.value / 1e6).toLocaleString("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}m as at ${formatDay(shares.asOf)}` : na}
          </dd>
          <dt>Market cap (approx.)</dt>
          <dd>{factsLoading ? wait : cap !== null ? `${fmtCap(cap)} ${priceCurrency ?? ""}`.trim() : na}</dd>
        </dl>
      )}
      <div className="sec-actions">
        <Button onClick={() => openSubpage("FA")}>Financials</Button>
        <Button onClick={() => openSubpage("FIL")}>Filings</Button>
      </div>
    </div>
  );
}

function DesBody({ listing }: { listing: Listing }) {
  const key = priceKeyOf(listing);
  const prices = usePrices([key]);
  const openSubpage = useSetSubpage();
  const isAdmin = useHasRole("admin");
  const quote = prices.quotes[key];
  const { portfolio, error: portfolioError } = usePortfolio();
  const base = portfolio ? `/api/portfolio/${encodeURIComponent(portfolio.portfolioId)}` : null;
  const id = listing.securityId;
  const positions = useApi<Position[]>(base && id ? `${base}/positions` : null);
  const trades = useApi<Trade[]>(base && id ? `${base}/trades?securityId=${encodeURIComponent(id)}&limit=200` : null);
  const position = positions.data?.find((p) => p.securityId === id && Number(p.quantity) !== 0) ?? null;
  const held = position !== null;
  const tagKnown = id === null || positions.data !== null;
  const gbpRate = quote ? (quote.currency === "GBP" ? "1" : (prices.fx[quote.currency]?.rate ?? null)) : null;

  useWindowStatus({
    source: quote ? (quote.source === "manual" ? "typed-in closes" : "Twelve Data") : "provider",
    rows: null,
    updatedAt: prices.fetchedAt,
    stale: quote?.stale ?? false,
  });

  return (
    <div className="page">
      <div className="sec-head">
        <Logo listing={listing} />
        <h1 className="sec-head__symbol">{listing.symbol}</h1>
        <span className="sec-head__sub">{listing.exchange}</span>
        <span>{listing.name}</span>
        <span className="sec-head__sub">{listing.assetClass}, {listing.currency}</span>
        {tagKnown && <span className={`sec-tag${held ? " sec-tag--held" : ""}`}>{held ? "Held" : "Not held"}</span>}
      </div>
      {!listing.active && <p className="sec-note">This listing is no longer active.</p>}
      <QuoteStrip listing={listing} quote={quote} missing={prices.missing[key]} loaded={prices.loaded || prices.error !== null} />
      <div className="sec-actions">
        <Button onClick={() => openSubpage("GP")}>Graph</Button>
        <Button onClick={() => openSubpage("PRICE")}>Prices</Button>
        {isAdmin && listing.securityId && <Button onClick={() => openSubpage("EDIT")}>Edit</Button>}
      </div>
      {US_MICS.includes(listing.exchange) && (
        <Company listing={listing} price={quote?.price ?? null} priceCurrency={quote?.currency ?? null} />
      )}
      <OurPosition
        listing={listing}
        position={position}
        loaded={positions.data !== null}
        failed={portfolioError !== null || (positions.error !== null && !positions.data)}
        trades={trades.data}
        price={quote?.price ?? null} currency={quote?.currency ?? null} gbpRate={gbpRate} />
      <p className="sec-ids">
        {listing.listingId}
        {listing.securityId ? ` · security ${listing.securityId}` : " · not in securities"}
      </p>
    </div>
  );
}

export default function Des({ ticker }: FeaturePageProps) {
  return <ListingGate ticker={ticker} usage="SEC <SYMBOL> DES">{(listing) => <DesBody listing={listing} />}</ListingGate>;
}
