import { Hono } from "hono";
import { z } from "zod";
import { isUniqueViolation, newId, parseBody } from "../../../core/api/http";
import { auditStatement, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import type { MonList } from "./types";

interface ListRow {
  list_id: string;
  name: string;
  symbols_json: string;
  is_shared: number;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT l.list_id, l.name, l.symbols_json, l.is_shared, l.note,
                       l.created_by, u.initials, l.created_at, l.version
                  FROM mon_lists l
                  LEFT JOIN users u ON u.user_id = l.created_by`;

function toJson(r: ListRow): MonList {
  let symbols: string[] = [];
  try {
    const parsed = JSON.parse(r.symbols_json) as unknown;
    if (Array.isArray(parsed)) symbols = parsed.map((s) => String(s));
  } catch {
    symbols = [];
  }
  return {
    listId: r.list_id,
    name: r.name,
    symbols,
    isShared: r.is_shared === 1,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

const symbolsField = z
  .array(z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()))
  .min(1)
  .max(50)
  .transform((arr) => [...new Set(arr)]);

const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  symbols: symbolsField,
  isShared: z.boolean().optional(),
  note: z.string().trim().max(500).nullish(),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(100).optional(),
    symbols: symbolsField.optional(),
    isShared: z.boolean().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const monApp = new Hono<AppEnv>();

// GET /api/mon/lists
monApp.get("/lists", async (c) => {
  const userId = c.var.user.userId;
  const { results } = await c.env.DB.prepare(
    `${SELECT} WHERE l.is_shared = 1 OR l.created_by = ? ORDER BY l.name COLLATE NOCASE`,
  )
    .bind(userId)
    .all<ListRow>();
  return c.json({ lists: results.map(toJson) });
});

// POST /api/mon/lists
monApp.post("/lists", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("mon");
  const now = new Date().toISOString();
  const isShared = body.isShared ?? true;
  const note = body.note || null;
  try {
    await writeWithAudit(db, {
      statements: [
        db
          .prepare(
            `INSERT INTO mon_lists (list_id, name, symbols_json, is_shared, note, created_by, created_at, version)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
          )
          .bind(id, body.name, JSON.stringify(body.symbols), isShared ? 1 : 0, note, c.var.user.userId, now),
      ],
      audit: {
        userId: c.var.user.userId,
        feature: "mon",
        action: "create",
        tableName: "mon_lists",
        recordId: id,
        after: { listId: id, name: body.name, symbols: body.symbols, isShared, note },
        requestId: c.var.requestId,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", `A watchlist named "${body.name}" already exists.`);
    throw e;
  }
  const row = await db.prepare(`${SELECT} WHERE l.list_id = ?`).bind(id).first<ListRow>();
  if (!row) throw new ApiError("internal", "Watchlist was not saved.");
  return c.json({ list: toJson(row) }, 201);
});

// PATCH /api/mon/lists/:id
monApp.patch("/lists/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE l.list_id = ?`).bind(id).first<ListRow>();
  if (!before) throw new ApiError("not_found", "No such watchlist.");
  if (before.is_shared === 0 && before.created_by !== c.var.user.userId) {
    throw new ApiError("forbidden", "You cannot modify another user's private watchlist.");
  }

  const set: Record<string, string | number | null> = {};
  if (body.name !== undefined) set["name"] = body.name;
  if (body.symbols !== undefined) set["symbols_json"] = JSON.stringify(body.symbols);
  if (body.isShared !== undefined) set["is_shared"] = body.isShared ? 1 : 0;
  if (body.note !== undefined) set["note"] = body.note;

  try {
    await versionedUpdate(
      db,
      { table: "mon_lists", pkColumn: "list_id", id, expectedVersion: body.version, set },
      {
        userId: c.var.user.userId,
        feature: "mon",
        action: "update",
        tableName: "mon_lists",
        recordId: id,
        before: toJson(before),
        after: { ...toJson(before), ...body, version: body.version + 1 },
        requestId: c.var.requestId,
      },
    );
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", "A watchlist with that name already exists.");
    throw e;
  }
  const after = await db.prepare(`${SELECT} WHERE l.list_id = ?`).bind(id).first<ListRow>();
  return c.json({ list: after ? toJson(after) : null });
});

// DELETE /api/mon/lists/:id
monApp.delete("/lists/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE l.list_id = ?`).bind(id).first<ListRow>();
  if (!before) throw new ApiError("not_found", "No such watchlist.");
  if (before.is_shared === 0 && before.created_by !== c.var.user.userId) {
    throw new ApiError("forbidden", "You cannot delete another user's private watchlist.");
  }
  await db.batch([
    db.prepare("DELETE FROM mon_lists WHERE list_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "mon",
      action: "delete",
      tableName: "mon_lists",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
