import type { JWTVerifyGetKey } from "jose";
import { createMiddleware } from "hono/factory";
import { ApiError } from "../errors";
import { ROLE_ORDER, type AppEnv, type AuthUser, type Role } from "../types";
import { verifyAccess } from "./access";

interface UserRow {
  user_id: string;
  email: string;
  username: string;
  initials: string;
  role: Role;
  active: number;
}

const USER_CACHE_TTL_MS = 60_000;
const userCache = new Map<string, { row: UserRow; expires: number }>();

/**
 * Drops the cached user row for one email, or all of them. Call after any write to users.
 * The cache is per Worker isolate, so another isolate can serve the old row for up to 60 s.
 */
export function clearUserCache(email?: string): void {
  if (email === undefined) userCache.clear();
  else userCache.delete(email.toLowerCase());
}

async function loadUser(db: D1Database, email: string): Promise<UserRow | null> {
  const key = email.toLowerCase();
  const hit = userCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.row;
  const row = await db
    .prepare("SELECT user_id, email, username, initials, role, active FROM users WHERE email = ? COLLATE NOCASE")
    .bind(email)
    .first<UserRow>();
  if (row) userCache.set(key, { row, expires: Date.now() + USER_CACHE_TTL_MS });
  else userCache.delete(key);
  return row;
}

export function authenticate(opts: { jwks?: JWTVerifyGetKey } = {}) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const identity = await verifyAccess(c.req.raw, c.env, opts.jwks);
    const row = await loadUser(c.env.DB, identity.email);
    if (!row || row.active !== 1) {
      throw new ApiError("forbidden", "You do not have access to this terminal.");
    }
    const user: AuthUser = {
      userId: row.user_id,
      email: row.email,
      username: row.username,
      initials: row.initials,
      role: row.role,
    };
    c.set("user", user);
    await next();
  });
}

export function requireRole(minRole: Role) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (ROLE_ORDER[c.var.user.role] < ROLE_ORDER[minRole]) {
      throw new ApiError("forbidden", `Your role cannot do this. Needs ${minRole}.`);
    }
    await next();
  });
}
