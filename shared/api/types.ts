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
export type TradeStatus = "booked" | "cancelled" | "amended";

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
  /** Initials of the user who booked it. */
  createdBy: string;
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
}

/** Response of book, amend and cancel. */
export interface TradeResult {
  trade: Trade;
  position: Position;
}
