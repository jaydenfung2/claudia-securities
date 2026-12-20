/**
 * Market data API contract (doc 05). Shared by the Worker routes in core/api/market.ts and the
 * browser. Amounts and rates are decimal strings, never numbers. Times are ISO 8601 UTC.
 *
 * Currency note: London prices are quoted in pence. A London security stores currency "GBX"
 * (prices and trade prices in pence) and converts to GBP at exactly 0.01.
 */

export type PriceSource = "twelvedata" | "yahoo" | "manual";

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
  /** Open, high, low, volume and 52-week range when the provider sent them. Absent for manual prices. */
  detail?: QuoteDetail | null;
}

/** One currency's rate into the base currency: 1 unit of the currency = rate units of base. */
export interface FxRate {
  rate: string;
  asOf: string;
  /** "fixed" for the base itself and GBX -> GBP. */
  source: "twelvedata" | "yahoo" | "fixed";
  stale: boolean;
}

/** Why a security has no quote. */
export type NoQuoteReason =
  | "not_covered" // the provider plan does not price this market and no manual price exists
  | "budget" // provider credits used up for now, and nothing cached or manual
  | "provider_error" // the provider failed or did not know the symbol, and nothing cached or manual
  | "no_key"; // TWELVE_DATA_API_KEY is not set, and no manual price exists

/**
 * GET /api/market/quotes?ids=sec_1,XNAS:NVDA&base=GBP  (up to 100 ids; base defaults to GBP).
 * An id is a securityId, or a listingId "<MIC>:<SYMBOL>" (contains a colon) for a listing that may
 * be only in the ticker directory. Results are keyed by the id as sent.
 */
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

/**
 * Extra fields from the provider's quote, when it sent them (Twelve Data /quote on any plan).
 * Decimal strings in the security's currency, volumes as whole-number strings. Each may be null.
 */
export interface QuoteDetail {
  open: string | null;
  high: string | null;
  low: string | null;
  volume: string | null;
  averageVolume: string | null;
  week52Low: string | null;
  week52High: string | null;
}

/** One daily bar. Prices are numbers (chart data, never used for booking or valuation). */
export interface Bar {
  /** YYYY-MM-DD */
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  /** null when unknown (manual closes, FX). */
  volume: number | null;
}

/**
 * GET /api/market/history/:listingId  (listingId "<MIC>:<SYMBOL>", or "FX:<FROM><TO>" e.g. "FX:GBPUSD")
 * Full daily history in one answer, oldest first. Priced listings come from the provider
 * (Twelve Data /time_series, 1day, outputsize 5000, 1 credit), stored in R2 and refetched at most
 * once after each US close. Listings the plan does not price come from prices_daily (manual).
 */
export interface HistoryResponse {
  listingId: string;
  /** Currency of the prices (GBX for London). For FX, the quote currency (USD for FX:GBPUSD). */
  currency: string;
  /** Oldest first. Empty when nothing is available yet. */
  bars: Bar[];
  source: "twelvedata" | "yahoo" | "manual";
  /** ISO UTC when the provider data was fetched, null for manual. */
  fetchedAt: string | null;
  /** True when an older copy is served because a fresh one could not be fetched. */
  stale: boolean;
  /** Why bars are empty or stale. null when fresh. */
  reason: NoQuoteReason | null;
  /** Set with reason "budget": seconds until the minute window has room. The browser retries then. */
  retryAfterSeconds: number | null;
}

/** GET /api/market/logo/:listingId  (1 credit, kept 30 days). url null when the provider has none. */
export interface LogoResponse {
  url: string | null;
}
