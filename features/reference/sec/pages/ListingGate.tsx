import type { ReactNode } from "react";
import type { Listing } from "@shared/api";
import { useListing } from "@shared/market";
import { EmptyState, ErrorState, LoadingRows, Select } from "@shared/ui";
import "../sec.css";

/**
 * Resolves a ticker to a listing for DES, GP and PRICE. Shows the loading, unknown and error
 * states, and an exchange picker when the symbol is listed on more than one exchange.
 */
export function ListingGate({
  ticker,
  usage,
  children,
}: {
  ticker: string | null;
  /** The command shape shown when there is no ticker, e.g. "SEC <SYMBOL> GP". */
  usage: string;
  children: (listing: Listing) => ReactNode;
}) {
  const r = useListing(ticker);
  if (!ticker) return <EmptyState>Type {usage}.</EmptyState>;
  if (r.loading && !r.listings) return <LoadingRows rows={6} />;
  if (r.unknown) return <EmptyState>No ticker {ticker}. Try SEC to search.</EmptyState>;
  if (r.error && !r.listings) return <ErrorState message="Could not look up this ticker." details={r.error.message} onRetry={r.reload} />;
  const listing = r.listing;
  if (!listing) return <EmptyState>No ticker {ticker}. Try SEC to search.</EmptyState>;
  return (
    <>
      {r.listings && r.listings.length > 1 && (
        <div className="page sec-gate">
          <div className="ui-form">
            <Select
              label="Exchange"
              value={listing.listingId}
              onChange={r.choose}
              options={r.listings.map((l) => ({ value: l.listingId, label: `${l.symbol} ${l.exchange}` }))}
            />
          </div>
        </div>
      )}
      <div key={listing.listingId}>{children(listing)}</div>
    </>
  );
}
