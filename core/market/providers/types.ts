import type { Bar, QuoteDetail } from "../../../shared/api/market";

export type ProviderFailure =
  | "rate_limited" // the provider's per-minute (or daily) limit
  | "auth" // key missing, wrong, or the plan does not allow the request
  | "not_found" // the provider does not know the symbol
  | "failed"; // network error, bad response, anything else

/** Messages never contain the API key or the provider's own text. */
export class ProviderError extends Error {
  readonly kind: ProviderFailure;
  constructor(kind: ProviderFailure, message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface QuoteRequest {
  /** Caller's key for the result map (the securityId, say). */
  key: string;
  symbol: string;
  /** MIC, e.g. XNAS, XLON. */
  mic: string;
  /** The security's own currency (GBX for London). */
  currency: string;
}

export interface ProviderQuote {
  price: string;
  previousClose: string | null;
  currency: string;
  asOf: string;
  /** null when the provider did not say. */
  marketOpen: boolean | null;
  /** Extra quote fields when sent (see QuoteDetail in shared/api/market.ts). */
  detail?: QuoteDetail | null;
}

export interface HistoryRequest {
  symbol: string;
  mic: string;
  currency: string;
}

/** Daily bars, oldest first, in the security's currency (GBX for London). */
export interface ProviderHistory {
  bars: Bar[];
  currency: string;
}

export interface FxRequest {
  key: string;
  from: string;
  to: string;
}

export interface ProviderFxRate {
  rate: string;
  asOf: string;
}

/** Per-key outcome plus the credits the call spent. A whole-call failure throws ProviderError instead. */
export interface BatchResult<T> {
  results: Map<string, T | ProviderError>;
  credits: number;
}

export interface MarketProvider {
  /** 1 credit per symbol sent. */
  quotes(requests: QuoteRequest[]): Promise<BatchResult<ProviderQuote>>;
  /** 1 credit per pair. */
  fx(requests: FxRequest[]): Promise<BatchResult<ProviderFxRate>>;
  /** Full daily history for one listing. 1 credit. Optional so other providers can leave it out. */
  dailyHistory?(req: HistoryRequest): Promise<{ value: ProviderHistory; credits: number }>;
  /** Daily history of an FX pair (from/to, e.g. GBP/USD). 1 credit. */
  fxHistory?(from: string, to: string): Promise<{ value: ProviderHistory; credits: number }>;
  /** Logo URL, null when none. 1 credit. */
  logo?(req: { symbol: string; mic: string }): Promise<{ value: string | null; credits: number }>;
}
