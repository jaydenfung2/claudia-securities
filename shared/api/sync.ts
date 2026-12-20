/**
 * GET /api/sync?since=<cursor>  (any signed-in role). Doc 12.
 *
 * One request returns every shared row that changed since `cursor`, so the device can keep its
 * own copy of the fund's data. The cursor is the newest audit_log.audit_id the device has seen.
 * since=0 (or missing, or older than the server is willing to replay) gives a full copy.
 *
 * Every row uses exactly the JSON shape of the matching read route, plus portfolioId where the
 * read route takes it from the URL, so the device can answer those routes itself.
 */
import type { Position, Trade } from "./types";

/** Same JSON as one row of GET /api/portfolio. */
export interface SyncPortfolio {
  portfolioId: string;
  name: string;
  baseCurrency: string;
  startingCapital?: string;
  inceptionDate?: string | null;
  benchmarkSymbol?: string;
  version?: number;
  [extra: string]: unknown;
}

/** Same JSON as one row of GET /api/securities (SecurityDetail in core/api/securities.ts). */
export interface SyncSecurity {
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  assetClass: string;
  currency: string;
  isin: string | null;
  active: boolean;
  version: number;
  [extra: string]: unknown;
}

/** A user as other people's screens need them. email is only sent to admins. */
export interface SyncUser {
  userId: string;
  username: string;
  initials: string;
  role: "view" | "research" | "trade" | "pm" | "admin";
  active: boolean;
  version: number;
  /** Only present when the caller is an admin. */
  email?: string;
  [extra: string]: unknown;
}

/** One manual close from prices_daily (same fields as GET /api/market/prices/:securityId rows, plus securityId). */
export interface SyncPrice {
  securityId: string;
  date: string;
  close: string;
  [extra: string]: unknown;
}

export interface SyncResponse {
  /** Newest audit_id covered by this answer. Send it as `since` next time. */
  cursor: number;
  /** true: these lists are the complete tables, replace the local copy. false: upsert these rows. */
  full: boolean;
  portfolios: SyncPortfolio[];
  securities: SyncSecurity[];
  /** Every status (proposed, booked, rejected, amended, cancelled). */
  trades: (Trade & { portfolioId: string })[];
  /** Including closed positions (quantity "0"). */
  positions: (Position & { portfolioId: string })[];
  users: SyncUser[];
  pricesDaily: SyncPrice[];
  /** ISO UTC server time of this answer. */
  serverTime: string;
}
