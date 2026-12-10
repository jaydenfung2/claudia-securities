import type { SymbolMatch } from "../../../shared/api/market";

/** A provider's search hit. The route adds existingSecurityId. */
export type ProviderMatch = Omit<SymbolMatch, "existingSecurityId">;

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
  /** 1 credit. */
  search(query: string): Promise<{ matches: ProviderMatch[]; credits: number }>;
  /** 1 credit per symbol sent. */
  quotes(requests: QuoteRequest[]): Promise<BatchResult<ProviderQuote>>;
  /** 1 credit per pair. */
  fx(requests: FxRequest[]): Promise<BatchResult<ProviderFxRate>>;
}
