export type Role = "view" | "trade" | "admin";

export const ROLE_ORDER: Record<Role, number> = { view: 0, trade: 1, admin: 2 };

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  /** R2 bucket pm-desktop: signed desktop installers served under /desktop/files. */
  DESKTOP_FILES: R2Bucket;
  /** R2 bucket pm-market-cache: daily price history and logo URLs fetched from the provider. */
  MARKET_CACHE?: R2Bucket;
  /** Oldest desktop app version allowed to run. Default 0.0.0. */
  MIN_APP_VERSION?: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  /** "dev" enables the local bypass. Set only in .dev.vars. */
  AUTH_MODE?: string;
  DEV_USER_EMAIL?: string;
  /** Twelve Data API key (secret). Unset means no provider prices; manual prices still work. */
  TWELVE_DATA_API_KEY?: string;
  /** Daily credit limit of the Twelve Data plan. Default 800. */
  TWELVE_DATA_DAILY_CREDITS?: string;
  /** Per-minute credit limit of the Twelve Data plan. Default 8. */
  TWELVE_DATA_MINUTE_CREDITS?: string;
  /** Comma list of MICs the plan has live prices for. Default "XNAS,XNYS,ARCX,XASE,BATS". */
  TWELVE_DATA_PRICED_MICS?: string;
}

export interface AuthUser {
  userId: string;
  email: string;
  username: string;
  initials: string;
  role: Role;
}

export interface Variables {
  user: AuthUser;
  requestId: string;
}

export interface AppEnv {
  Bindings: Env;
  Variables: Variables;
}
