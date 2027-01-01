import { Hono } from "hono";
import { z } from "zod";
import { auditStatement } from "../../worker/db/audit";
import { safeJsonParse } from "../../worker/db/crud";
import { ApiError, conflictError } from "../../worker/errors";
import type { AppEnv } from "../../worker/types";
import { parseBody } from "./http";

/** The autosaved layout. Kept lower case; every other name is stored UPPERCASE. */
const CURRENT = "_current";
const MAX_BODY_BYTES = 64 * 1024;

/** Validates and normalises a layout name from the URL. Anything else is a 400. */
function normaliseName(raw: string): string {
  if (raw.toLowerCase() === CURRENT) return CURRENT;
  if (!/^[A-Za-z0-9]{1,20}$/.test(raw)) {
    throw new ApiError("bad_request", `name: use ${CURRENT} or 1 to 20 letters and digits.`);
  }
  return raw.toUpperCase();
}

const putSchema = z.strictObject({
  version: z.number().int().min(1),
  body: z.record(z.string(), z.unknown()),
  updatedAt: z
    .string()
    .refine((s) => !Number.isNaN(Date.parse(s)), "Use an ISO date and time")
    .optional(),
});

interface LayoutRow {
  name: string;
  version: number;
  body: string;
  updated_at: string;
}

const auditShape = (r: LayoutRow) => ({ name: r.name, version: r.version, body: safeJsonParse<Record<string, unknown>>(r.body, {}), updatedAt: r.updated_at });

async function load(db: D1Database, userId: string, name: string): Promise<LayoutRow | null> {
  return db
    .prepare("SELECT name, version, body, updated_at FROM user_layouts WHERE user_id = ? AND name = ?")
    .bind(userId, name)
    .first<LayoutRow>();
}

/** Window layouts for the signed-in user. Every query is scoped to c.var.user.userId. */
export const layoutsApp = new Hono<AppEnv>();

// GET /api/layouts
layoutsApp.get("/", async (c) => {
  const { results } = await c.env.DB
    .prepare("SELECT name, version, updated_at FROM user_layouts WHERE user_id = ? ORDER BY name")
    .bind(c.var.user.userId)
    .all<{ name: string; version: number; updated_at: string }>();
  return c.json({ layouts: results.map((r) => ({ name: r.name, version: r.version, updatedAt: r.updated_at })) });
});

// GET /api/layouts/:name
layoutsApp.get("/:name", async (c) => {
  const name = normaliseName(c.req.param("name"));
  const row = await load(c.env.DB, c.var.user.userId, name);
  if (!row) throw new ApiError("not_found", "No such layout.");
  return c.json({ name: row.name, version: row.version, body: safeJsonParse<Record<string, unknown>>(row.body, {}), updatedAt: row.updated_at });
});

// PUT /api/layouts/:name  (upsert; 409 when the client's updatedAt is older than the stored row)
layoutsApp.put("/:name", async (c) => {
  const name = normaliseName(c.req.param("name"));
  const input = await parseBody(c.req.raw, putSchema);
  const userId = c.var.user.userId;
  const db = c.env.DB;
  const text = JSON.stringify(input.body);
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    throw new ApiError("bad_request", "body: a layout can be at most 64 KB.");
  }
  const before = await load(db, userId, name);
  if (before && input.updatedAt !== undefined && Date.parse(input.updatedAt) < Date.parse(before.updated_at)) {
    throw conflictError();
  }
  const updatedAt = new Date().toISOString();
  const upsert = db
    .prepare(
      `INSERT INTO user_layouts (user_id, name, version, body, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id, name) DO UPDATE SET version = excluded.version, body = excluded.body, updated_at = excluded.updated_at`,
    )
    .bind(userId, name, input.version, text, updatedAt);
  const after: LayoutRow = { name, version: input.version, body: text, updated_at: updatedAt };
  if (name === CURRENT) {
    await upsert.run();
  } else {
    await db.batch([
      upsert,
      auditStatement(db, {
        userId, feature: "layout", action: before ? "update" : "create", tableName: "user_layouts",
        recordId: `${userId}/${name}`, before: before ? auditShape(before) : undefined, after: auditShape(after),
        requestId: c.var.requestId,
      }),
    ]);
  }
  return c.json({ name, version: input.version, updatedAt });
});

// DELETE /api/layouts/:name  (204)
layoutsApp.delete("/:name", async (c) => {
  const name = normaliseName(c.req.param("name"));
  const userId = c.var.user.userId;
  const db = c.env.DB;
  const before = await load(db, userId, name);
  if (!before) throw new ApiError("not_found", "No such layout.");
  const del = db.prepare("DELETE FROM user_layouts WHERE user_id = ? AND name = ?").bind(userId, name);
  if (name === CURRENT) {
    await del.run();
  } else {
    await db.batch([
      del,
      auditStatement(db, {
        userId, feature: "layout", action: "delete", tableName: "user_layouts",
        recordId: `${userId}/${name}`, before: auditShape(before), requestId: c.var.requestId,
      }),
    ]);
  }
  return c.body(null, 204);
});
