import { Hono } from "hono";
import { z } from "zod";
import { clearUserCache, requireRole } from "../../worker/auth/middleware";
import { versionedUpdate, writeWithAudit } from "../../worker/db/audit";
import { ApiError } from "../../worker/errors";
import type { AppEnv } from "../../worker/types";
import { isUniqueViolation, newId, parseBody } from "./http";
import { getAccessSyncStatus, syncAllUsersToAccess, updateAccessEmail } from "./cloudflareAccess";

export interface UserRow {
  user_id: string;
  email: string;
  username: string;
  initials: string;
  role: "view" | "research" | "trade" | "pm" | "admin";
  active: number;
  created_at: string;
  version: number;
}

export const USER_COLUMNS = "user_id, email, username, initials, role, active, created_at, version";

/** A person who can sign in, as returned by the users routes. */
export interface UserDetail {
  userId: string;
  email: string;
  username: string;
  initials: string;
  role: "view" | "research" | "trade" | "pm" | "admin";
  active: boolean;
  createdAt: string;
  version: number;
}

export const detail = (r: UserRow): UserDetail => ({
  userId: r.user_id,
  email: r.email,
  username: r.username,
  initials: r.initials,
  role: r.role,
  active: r.active === 1,
  createdAt: r.created_at,
  version: r.version,
});

const ROLES = ["view", "research", "trade", "pm", "admin"] as const;

const emailField = z
  .string()
  .trim()
  .max(254)
  .transform((s) => s.toLowerCase())
  .pipe(z.string().email("Enter a valid email address."));
const usernameField = z
  .string()
  .trim()
  .transform((s) => s.toLowerCase())
  .pipe(z.string().regex(/^[a-z0-9._-]{2,32}$/, "Username is 2 to 32 characters, using a to z, 0 to 9, dot, dash or underscore."));
const initialsField = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{1,4}$/, "Initials are 1 to 4 letters."));

const createSchema = z.strictObject({
  email: emailField,
  username: usernameField,
  initials: initialsField,
  role: z.enum(ROLES),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    role: z.enum(ROLES).optional(),
    active: z.boolean().optional(),
    username: usernameField.optional(),
    initials: initialsField.optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const usersApp = new Hono<AppEnv>();
usersApp.use("*", requireRole("admin"));

// GET /api/users -> { users, accessSync }, active first then username.
usersApp.get("/", async (c) => {
  const { results } = await c.env.DB
    .prepare(`SELECT ${USER_COLUMNS} FROM users ORDER BY active DESC, username COLLATE NOCASE`)
    .all<UserRow>();
  return c.json({ users: results.map(detail), accessSync: getAccessSyncStatus(c.env) });
});

// POST /api/users
usersApp.post("/", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("user");

  const clash = async (): Promise<ApiError | null> => {
    const row = await db
      .prepare("SELECT email, username FROM users WHERE email = ? COLLATE NOCASE OR username = ?")
      .bind(body.email, body.username)
      .first<{ email: string; username: string }>();
    if (!row) return null;
    return row.email.toLowerCase() === body.email
      ? new ApiError("conflict", "That email is already a user.")
      : new ApiError("conflict", "That username is already taken.");
  };
  const first = await clash();
  if (first) throw first;

  const row = db
    .prepare("INSERT INTO users (user_id, email, username, initials, role, active, version) VALUES (?, ?, ?, ?, ?, 1, 1)")
    .bind(id, body.email, body.username, body.initials, body.role);
  try {
    await writeWithAudit(db, {
      statements: [row],
      audit: {
        userId: c.var.user.userId,
        feature: "users",
        action: "create",
        tableName: "users",
        recordId: id,
        after: { userId: id, email: body.email, username: body.username, initials: body.initials, role: body.role, active: true, version: 1 },
        requestId: c.var.requestId,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw (await clash()) ?? new ApiError("conflict", "That person already exists.");
    throw e;
  }
  clearUserCache(body.email);
  const created = await db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE user_id = ?`).bind(id).first<UserRow>();
  if (!created) throw new ApiError("internal", "Could not read the new user.");
  const accessSync = await updateAccessEmail(c.env, body.email, true);
  return c.json({ user: detail(created), accessSync }, 201);
});

// PATCH /api/users/:id  (versioned: 409 when stale)
usersApp.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchSchema);
  const db = c.env.DB;
  const before = await db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE user_id = ?`).bind(id).first<UserRow>();
  if (!before) throw new ApiError("not_found", "No such user.");

  const roleChanges = body.role !== undefined && body.role !== before.role;
  const deactivates = body.active === false && before.active === 1;
  if (id === c.var.user.userId && (roleChanges || deactivates)) {
    throw new ApiError("bad_request", "You cannot remove your own admin access.");
  }
  const losesAdmin = before.role === "admin" && before.active === 1 && (roleChanges || deactivates);
  if (losesAdmin) {
    const others = await db
      .prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND user_id <> ?")
      .bind(id)
      .first<{ n: number }>();
    if (!others || others.n === 0) throw new ApiError("bad_request", "There must be at least one active admin.");
  }

  const set: Record<string, string | number | null> = {};
  if (body.role !== undefined) set["role"] = body.role;
  if (body.active !== undefined) set["active"] = body.active ? 1 : 0;
  if (body.username !== undefined) set["username"] = body.username;
  if (body.initials !== undefined) set["initials"] = body.initials;

  const after = {
    ...detail(before),
    ...(body.role !== undefined && { role: body.role }),
    ...(body.active !== undefined && { active: body.active }),
    ...(body.username !== undefined && { username: body.username }),
    ...(body.initials !== undefined && { initials: body.initials }),
    version: body.version + 1,
  };
  try {
    await versionedUpdate(
      db,
      { table: "users", pkColumn: "user_id", id, expectedVersion: body.version, set },
      {
        userId: c.var.user.userId,
        feature: "users",
        action: "update",
        tableName: "users",
        recordId: id,
        before: detail(before),
        after,
        requestId: c.var.requestId,
      },
    );
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", "That username is already taken.");
    throw e;
  }
  clearUserCache(before.email);
  const row = await db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE user_id = ?`).bind(id).first<UserRow>();
  const accessSync = body.active !== undefined ? await updateAccessEmail(c.env, before.email, body.active) : undefined;
  return c.json({ user: row ? detail(row) : after, ...(accessSync ? { accessSync } : {}) });
});

const accessSyncSchema = z.strictObject({
  email: emailField.optional(),
  allow: z.boolean().optional(),
});

// GET /api/users/access-status -> live server-only check (not intercepted by local IndexedDB mirror).
usersApp.get("/access-status", (c) => {
  return c.json(getAccessSyncStatus(c.env));
});

// POST /api/users/access-sync -> admin-only manual add/remove or full reconcile with Cloudflare Access.
usersApp.post("/access-sync", async (c) => {
  const raw = await c.req.text();
  const parsed = raw.trim() ? await parseBody(new Request(c.req.url, { method: "POST", body: raw, headers: c.req.raw.headers }), accessSyncSchema) : {};
  if (!getAccessSyncStatus(c.env).configured) {
    throw new ApiError("bad_request", "Cloudflare Access sync is not configured on this server (set CF_ACCESS_API_TOKEN, CF_ACCOUNT_ID, and CF_ACCESS_GROUP_ID).");
  }
  const db = c.env.DB;
  let result;
  if (parsed.email) {
    result = await updateAccessEmail(c.env, parsed.email, parsed.allow ?? true);
  } else {
    const { results } = await db.prepare("SELECT email, active FROM users").all<{ email: string; active: number }>();
    const activeEmails = results.filter((r) => r.active === 1).map((r) => r.email);
    const inactiveEmails = results.filter((r) => r.active === 0).map((r) => r.email);
    result = await syncAllUsersToAccess(c.env, activeEmails, inactiveEmails);
  }
  if (!result.synced) {
    throw new ApiError("bad_request", result.message);
  }
  await writeWithAudit(db, {
    statements: [],
    audit: {
      userId: c.var.user.userId,
      feature: "users",
      action: "access_sync",
      tableName: "users",
      recordId: parsed.email ?? "all",
      after: result,
      requestId: c.var.requestId,
    },
  });
  return c.json({ accessSync: result });
});
