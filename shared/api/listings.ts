/**
 * Listings API contract. A listing is one symbol on one exchange, identified by
 * listingId "<MIC>:<SYMBOL>" (e.g. "XNAS:NVDA"). A listing can be a row of `securities`
 * (the fund's own universe) or only a row of `security_directory` (any US ticker).
 * Looking at a listing never promotes it into `securities`. Market data for listings is
 * keyed by listingId, so browsing writes nothing to D1.
 */

/** GET /api/listings/resolve/:symbol  (SYMBOL or EXCHANGE:SYMBOL). 404 when nothing matches. */
export interface Listing {
  /** "<MIC>:<SYMBOL>", e.g. "XNAS:NVDA". */
  listingId: string;
  symbol: string;
  /** MIC */
  exchange: string;
  name: string;
  assetClass: string;
  /** Security currency (GBX for London). */
  currency: string;
  /** Set when the listing is a row of `securities`. */
  securityId: string | null;
  active: boolean;
  /** Where the row came from. A symbol in both tables is returned once, as "securities". */
  source: "securities" | "directory";
}

/** listingId for a symbol and MIC. */
export const listingIdOf = (exchange: string, symbol: string): string => `${exchange}:${symbol}`;

/** Key the shared price store and /api/market/quotes use for a listing: the securityId when it has one, else the listingId. */
export const priceKeyOf = (l: Pick<Listing, "securityId" | "listingId">): string => l.securityId ?? l.listingId;
