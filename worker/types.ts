export type Role = "view" | "research" | "trade" | "pm" | "admin";

export const ROLE_ORDER: Record<Role, number> = { view: 0, research: 1, trade: 2, pm: 3, admin: 4 };

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  /** R2 bucket pm-desktop: signed desktop installers served under /desktop/files. */
  DESKTOP_FILES: R2Bucket;
  /** Oldest desktop app version allowed to run. Default 0.0.0. */
  MIN_APP_VERSION?: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  /** "dev" enables the local bypass. Set only in .dev.vars. */
  AUTH_MODE?: string;
  DEV_USER_EMAIL?: string;
  /** Optional Cloudflare Zero Trust API token (set via `wrangler secret put`) for admin Access allowlist sync. */
  CF_ACCESS_API_TOKEN?: string;
  /** Cloudflare Account ID for Zero Trust Access API calls. */
  CF_ACCOUNT_ID?: string;
  /** Recommended: reusable Cloudflare Access Group ID whose include list holds allowed emails. */
  CF_ACCESS_GROUP_ID?: string;
  /** Alternative to Access Group: direct Access App ID + Policy ID. */
  CF_ACCESS_APP_ID?: string;
  CF_ACCESS_POLICY_ID?: string;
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
