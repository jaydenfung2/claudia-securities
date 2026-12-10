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

export function authenticate(opts: { jwks?: JWTVerifyGetKey } = {}) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const identity = await verifyAccess(c.req.raw, c.env, opts.jwks);
    const row = await c.env.DB.prepare(
      "SELECT user_id, email, username, initials, role, active FROM users WHERE email = ? COLLATE NOCASE",
    )
      .bind(identity.email)
      .first<UserRow>();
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
