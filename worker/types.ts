export type Role = "view" | "trade" | "admin";

export const ROLE_ORDER: Record<Role, number> = { view: 0, trade: 1, admin: 2 };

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
