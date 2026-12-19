import { Hono } from "hono";
import { z } from "zod";
import { isUniqueViolation, newId, parseBody } from "../../../core/api/http";
import { auditStatement, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import {
  SCREEN_FIELD_KEYS,
  SCREEN_OPS,
  type FactorWeights,
  type SavedScreen,
  type ScreenRule,
} from "./types";

interface ScreenRow {
  screen_id: string;
  name: string;
  rules_json: string;
  weights_json: string | null;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT s.screen_id, s.name, s.rules_json, s.weights_json, s.note,
                       s.created_by, u.initials, s.created_at, s.version
                  FROM eqs_screens s
                  LEFT JOIN users u ON u.user_id = s.created_by`;

function safeParseRules(json: string): ScreenRule[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as ScreenRule[]) : [];
  } catch {
    return [];
  }
}

function safeParseWeights(json: string | null): FactorWeights | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as unknown;
    if (typeof parsed === "object" && parsed !== null) return parsed as FactorWeights;
    return null;
  } catch {
    return null;
  }
}

function toJson(r: ScreenRow): SavedScreen {
  return {
    screenId: r.screen_id,
    name: r.name,
    rules: safeParseRules(r.rules_json),
    weights: safeParseWeights(r.weights_json),
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

const ruleSchema = z
  .strictObject({
    id: z.string().trim().min(1).max(64).optional(),
    field: z.enum(SCREEN_FIELD_KEYS),
    op: z.enum(SCREEN_OPS),
    value: z.number().finite(),
    valueTo: z.number().finite().nullish(),
  })
  .refine(
    (r) => r.op !== "between" || (r.valueTo !== undefined && r.valueTo !== null),
    "Between rules require an upper bound (valueTo).",
  );

const rulesField = z.array(ruleSchema).max(25);

const weightsSchema = z.strictObject({
  value: z.number().finite().min(0).max(1000),
  quality: z.number().finite().min(0).max(1000),
  growth: z.number().finite().min(0).max(1000),
  momentum: z.number().finite().min(0).max(1000),
  lowVol: z.number().finite().min(0).max(1000),
});

const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  rules: rulesField,
  weights: weightsSchema.nullish(),
  note: z.string().trim().max(500).nullish(),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(100).optional(),
    rules: rulesField.optional(),
    weights: weightsSchema.nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const eqsApp = new Hono<AppEnv>();

// GET /api/eqs/screens
eqsApp.get("/screens", async (c) => {
  const { results } = await c.env.DB.prepare(`${SELECT} ORDER BY s.name COLLATE NOCASE`).all<ScreenRow>();
  return c.json({ screens: results.map(toJson) });
});

// POST /api/eqs/screens
eqsApp.post("/screens", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("eqs");
  const now = new Date().toISOString();
  const weightsJson = body.weights ? JSON.stringify(body.weights) : null;
  const note = body.note ? body.note : null;

  try {
    await writeWithAudit(db, {
      statements: [
        db
          .prepare(
            `INSERT INTO eqs_screens (screen_id, name, rules_json, weights_json, note, created_by, created_at, version)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
          )
          .bind(id, body.name, JSON.stringify(body.rules), weightsJson, note, c.var.user.userId, now),
      ],
      audit: {
        userId: c.var.user.userId,
        feature: "eqs",
        action: "create",
        tableName: "eqs_screens",
        recordId: id,
        after: {
          screenId: id,
          name: body.name,
          rules: body.rules,
          weights: body.weights ?? null,
          note,
        },
        requestId: c.var.requestId,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", `A screen named "${body.name}" already exists.`);
    throw e;
  }

  const row = await db.prepare(`${SELECT} WHERE s.screen_id = ?`).bind(id).first<ScreenRow>();
  if (!row) throw new ApiError("internal", "Screen was not saved.");
  return c.json({ screen: toJson(row) }, 201);
});

// PATCH /api/eqs/screens/:id
eqsApp.patch("/screens/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE s.screen_id = ?`).bind(id).first<ScreenRow>();
  if (!before) throw new ApiError("not_found", "No such saved screen.");

  const set: Record<string, string | number | null> = {};
  if (body.name !== undefined) set["name"] = body.name;
  if (body.rules !== undefined) set["rules_json"] = JSON.stringify(body.rules);
  if (body.weights !== undefined) set["weights_json"] = body.weights === null ? null : JSON.stringify(body.weights);
  if (body.note !== undefined) set["note"] = body.note;

  const beforeJson = toJson(before);
  try {
    await versionedUpdate(
      db,
      { table: "eqs_screens", pkColumn: "screen_id", id, expectedVersion: body.version, set },
      {
        userId: c.var.user.userId,
        feature: "eqs",
        action: "update",
        tableName: "eqs_screens",
        recordId: id,
        before: beforeJson,
        after: { ...beforeJson, ...body, version: body.version + 1 },
        requestId: c.var.requestId,
      },
    );
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", "A screen with that name already exists.");
    throw e;
  }

  const after = await db.prepare(`${SELECT} WHERE s.screen_id = ?`).bind(id).first<ScreenRow>();
  return c.json({ screen: after ? toJson(after) : null });
});

// DELETE /api/eqs/screens/:id
eqsApp.delete("/screens/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE s.screen_id = ?`).bind(id).first<ScreenRow>();
  if (!before) throw new ApiError("not_found", "No such saved screen.");
  await db.batch([
    db.prepare("DELETE FROM eqs_screens WHERE screen_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "eqs",
      action: "delete",
      tableName: "eqs_screens",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
