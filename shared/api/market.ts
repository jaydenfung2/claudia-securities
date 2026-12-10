/**
 * Market data API contract (doc 05). Shared by the Worker routes in core/api/market.ts and the
 * browser. Amounts and rates are decimal strings, never numbers. Times are ISO 8601 UTC.
 *
 * Currency note: London prices are quoted in pence. A London security stores currency "GBX"
 * (prices and trade prices in pence) and converts to GBP at exactly 0.01.
 */

/** GET /api/market/search?q=  — one provider match. */
export interface SymbolMatch {
  /** Display symbol, upper case, as it would be stored in securities.symbol. */
  symbol: string;
  name: string;
  /** MIC, e.g. XNAS, XNYS, XLON. */
  exchange: string;
  /** ISO code, with London pence normalised to "GBX". */
  currency: string;
  /** Our asset class: "equity" or "etf". */
  assetClass: "equity" | "etf";
  country: string | null;
  /** True when the provider's free plan has live prices for it. False for London on the free plan. */
  livePrices: boolean;
  /** The securityId when this symbol and exchange is already in SEC, else null. */
  existingSecurityId: string | null;
}

export type PriceSource = "twelvedata" | "manual";

/** One security's latest price, in the security's own currency (GBX securities in pence). */
export interface Quote {
  price: string;
  previousClose: string | null;
  currency: string;
  /** When the price was set at the source (provider timestamp, or the manual price date at 00:00Z). */
  asOf: string;
  source: PriceSource;
  /** True while the security's market is open, false when closed, null when unknown (manual). */
  marketOpen: boolean | null;
  /** True when this is an older copy kept because a fresh one could not be fetched. */
  stale: boolean;
}

/** One currency's rate into the base currency: 1 unit of the currency = rate units of base. */
export interface FxRate {
  rate: string;
  asOf: string;
  /** "fixed" for the base itself and GBX -> GBP. */
  source: "twelvedata" | "fixed";
  stale: boolean;
}

/** Why a security has no quote. */
export type NoQuoteReason =
  | "not_covered" // the provider plan does not price this market and no manual price exists
  | "budget" // provider credits used up for now, and nothing cached or manual
  | "provider_error" // the provider failed or did not know the symbol, and nothing cached or manual
  | "no_key"; // TWELVE_DATA_API_KEY is not set, and no manual price exists

/** GET /api/market/quotes?ids=sec_1,sec_2&base=GBP  (ids: up to 100 securityIds; base defaults to GBP) */
export interface QuotesResponse {
  base: string;
  /** Every requested id appears exactly once, either here or in `missing`. Unknown ids go to missing as provider_error. */
  quotes: Record<string, Quote>;
  missing: Record<string, NoQuoteReason>;
  /** Keyed by currency code, for every currency of the requested securities plus the base. Absent when no rate is available. */
  fx: Record<string, FxRate>;
  budget: {
    /** Provider credits used today (UTC day), as counted by this system. */
    usedToday: number;
    dailyLimit: number;
    /** True when the provider has no key configured. */
    noKey: boolean;
  };
}

/** One row of GET /api/market/prices/:securityId?limit=  (newest first, default 30, max 365). */
export interface DailyPrice {
  /** YYYY-MM-DD */
  date: string;
  close: string;
  source: string;
}

/**
 * PUT /api/market/prices/:securityId/:date  body { close: "123.45" }  (role trade).
 * Upserts a manual close (source "manual"), audited. Returns the saved DailyPrice.
 * date must be YYYY-MM-DD and not in the future (UK date). close is a positive decimal.
 */
export interface ManualPriceBody {
  close: string;
}
