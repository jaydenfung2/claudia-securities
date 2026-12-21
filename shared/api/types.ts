/** Shapes returned by the core portfolio routes. Amounts are decimal strings, never numbers. */

/** A row of GET /api/portfolio/:id/positions. Closed positions have quantity "0". */
export interface Position {
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  assetClass: string;
  currency: string;
  quantity: string;
  avgCost: string;
  realisedPnl: string;
  updatedAt: string;
}

export type TradeSide = "buy" | "sell" | "short" | "cover";
export type TradeStatus = "proposed" | "booked" | "rejected" | "cancelled" | "amended";
export type SizingMode = "shares" | "gbp_notional" | "pct_nav" | "pct_capital";

/** A row of GET /api/portfolio/:id/trades, newest first. */
export interface Trade {
  tradeId: string;
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  currency: string;
  side: TradeSide;
  quantity: string;
  price: string;
  fees: string;
  /** YYYY-MM-DD */
  tradeDate: string;
  settleDate: string | null;
  status: TradeStatus;
  supersedes: string | null;
  note: string | null;
  /** GBP per 1 unit of trade currency (0.01 for GBX, 1 for GBP). Null on legacy rows. */
  fxRate?: string | null;
  /** Settlement currency (e.g. GBP, USD). Null defaults to portfolio base currency. */
  fxPolicy?: "topup" | "overdraft" | "funding" | null;
  settlementCurrency?: string | null;
  sizingMode?: string | null;
  execPriceSource?: string | null;
  /** Points to parent equity trade when this row is an auto-booked CASH:<CCY> leg. */
  linkedTradeId?: string | null;
  /** Username of the user who booked or proposed it (kept for compatibility). */
  createdBy: string;
  /** Username of the user who proposed it. */
  proposedBy?: string;
  /** Username of the PM/admin who signed off on it, or null when pending/unapproved. */
  approvedBy?: string | null;
  /** ISO UTC timestamp of PM sign-off. */
  approvedAt?: string | null;
  /** Username of the PM/admin who rejected it. */
  rejectedBy?: string | null;
  /** ISO UTC timestamp of rejection. */
  rejectedAt?: string | null;
  /** Optional PM rejection reason. */
  rejectionReason?: string | null;
  /** ISO UTC */
  createdAt: string;
  version: number;
}

/** Body of a book or amend call (amend also sends `version`). */
export interface TradeBody {
  securityId: string;
  side: TradeSide;
  quantity: string;
  price: string;
  fees?: string;
  tradeDate: string;
  settleDate?: string;
  note?: string;
  fxRate?: string;
  fxPolicy?: "topup" | "overdraft";
  settlementCurrency?: string;
  sizingMode?: SizingMode;
  execPriceSource?: string;
}

/** Response of book, amend and cancel. */
export interface TradeResult {
  trade: Trade;
  position: Position;
}
