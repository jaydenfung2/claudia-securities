/**
 * Ticker directory API contract. The directory is a read-only lookup table of every listed ticker
 * (US for now, from the Nasdaq Trader symbol files). It is separate from `securities`, which holds
 * only what the fund trades or holds. A directory row becomes a securities row on first use
 * ("promote").
 */

/** GET /api/directory/search?q=&limit=  (default limit 10, max 25) */
export interface DirectoryHit {
  /** Stable id: "<MIC>:<SYMBOL>", e.g. "XNAS:NVDA". */
  directoryId: string;
  /** Display symbol, upper case. */
  symbol: string;
  /** MIC, e.g. XNAS, XNYS, XASE, ARCX, BATS, IEXG. */
  exchange: string;
  name: string;
  /** "etf" when the source flags it as an ETF, otherwise "equity". */
  assetClass: "equity" | "etf";
  /** Always "USD" for the US directory. */
  currency: string;
  /** The securityId when this symbol and exchange is already in `securities`, else null. */
  securityId: string | null;
}

/**
 * POST /api/directory/:directoryId/promote  (role trade or admin)
 * Creates the securities row for a directory ticker, or returns the existing one unchanged.
 * Body: none. Responds 201 with a new row, 200 with an existing one. 404 when the id is unknown
 * or the directory row is inactive and no securities row exists.
 * The response has the same shape as the securities routes (SecurityDetail in core/api/securities.ts).
 */
export interface PromotedSecurity {
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  assetClass: string;
  currency: string;
  isin: string | null;
  active: boolean;
  version: number;
}
