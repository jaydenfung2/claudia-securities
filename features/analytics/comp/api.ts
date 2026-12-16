import { Hono } from "hono";
import { z } from "zod";
import { isUniqueViolation, newId, parseBody } from "../../../core/api/http";
import { auditStatement, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";

export interface CompGroup {
  groupId: string;
  name: string;
  anchorTicker: string | null;
  symbols: string[];
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

interface GroupRow {
  group_id: string;
  name: string;
  anchor_ticker: string | null;
  symbols_json: string;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT g.group_id, g.name, g.anchor_ticker, g.symbols_json, g.note,
                       g.created_by, u.initials, g.created_at, g.version
                  FROM comp_groups g
                  LEFT JOIN users u ON u.user_id = g.created_by`;

function toJson(r: GroupRow): CompGroup {
  let symbols: string[] = [];
  try {
    const parsed = JSON.parse(r.symbols_json) as unknown;
    if (Array.isArray(parsed)) symbols = parsed.map((s) => String(s));
  } catch {
    symbols = [];
  }
  return {
    groupId: r.group_id,
    name: r.name,
    anchorTicker: r.anchor_ticker,
    symbols,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

const symbolsField = z
  .array(z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()))
  .min(1)
  .max(20)
  .transform((arr) => [...new Set(arr)]);

const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  anchorTicker: z
    .string()
    .trim()
    .max(20)
    .transform((s) => (s === "" ? null : s.toUpperCase()))
    .nullish(),
  symbols: symbolsField,
  note: z.string().trim().max(500).nullish(),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(100).optional(),
    anchorTicker: z
      .string()
      .trim()
      .max(20)
      .transform((s) => (s === "" ? null : s.toUpperCase()))
      .nullable()
      .optional(),
    symbols: symbolsField.optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const compApp = new Hono<AppEnv>();

// GET /api/comp/groups
compApp.get("/groups", async (c) => {
  const { results } = await c.env.DB.prepare(`${SELECT} ORDER BY g.name COLLATE NOCASE`).all<GroupRow>();
  return c.json({ groups: results.map(toJson) });
});

// POST /api/comp/groups
compApp.post("/groups", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("cmp");
  const now = new Date().toISOString();
  const anchor = body.anchorTicker ?? null;
  const note = body.note || null;
  try {
    await writeWithAudit(db, {
      statements: [
        db
          .prepare(
            `INSERT INTO comp_groups (group_id, name, anchor_ticker, symbols_json, note, created_by, created_at, version)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
          )
          .bind(id, body.name, anchor, JSON.stringify(body.symbols), note, c.var.user.userId, now),
      ],
      audit: {
        userId: c.var.user.userId,
        feature: "comp",
        action: "create",
        tableName: "comp_groups",
        recordId: id,
        after: { groupId: id, name: body.name, anchorTicker: anchor, symbols: body.symbols, note },
        requestId: c.var.requestId,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", `A peer group named "${body.name}" already exists.`);
    throw e;
  }
  const row = await db.prepare(`${SELECT} WHERE g.group_id = ?`).bind(id).first<GroupRow>();
  if (!row) throw new ApiError("internal", "Group was not saved.");
  return c.json({ group: toJson(row) }, 201);
});

// PATCH /api/comp/groups/:id
compApp.patch("/groups/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE g.group_id = ?`).bind(id).first<GroupRow>();
  if (!before) throw new ApiError("not_found", "No such peer group.");

  const set: Record<string, string | number | null> = {};
  if (body.name !== undefined) set["name"] = body.name;
  if (body.anchorTicker !== undefined) set["anchor_ticker"] = body.anchorTicker;
  if (body.symbols !== undefined) set["symbols_json"] = JSON.stringify(body.symbols);
  if (body.note !== undefined) set["note"] = body.note;

  try {
    await versionedUpdate(
      db,
      { table: "comp_groups", pkColumn: "group_id", id, expectedVersion: body.version, set },
      {
        userId: c.var.user.userId,
        feature: "comp",
        action: "update",
        tableName: "comp_groups",
        recordId: id,
        before: toJson(before),
        after: { ...toJson(before), ...body, version: body.version + 1 },
        requestId: c.var.requestId,
      },
    );
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", "A peer group with that name already exists.");
    throw e;
  }
  const after = await db.prepare(`${SELECT} WHERE g.group_id = ?`).bind(id).first<GroupRow>();
  return c.json({ group: after ? toJson(after) : null });
});

// DELETE /api/comp/groups/:id
compApp.delete("/groups/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE g.group_id = ?`).bind(id).first<GroupRow>();
  if (!before) throw new ApiError("not_found", "No such peer group.");
  await db.batch([
    db.prepare("DELETE FROM comp_groups WHERE group_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "comp",
      action: "delete",
      tableName: "comp_groups",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
