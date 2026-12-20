import { Hono } from "hono";
import { z } from "zod";
import { isUniqueViolation, newId, parseBody } from "../../../core/api/http";
import { auditStatement, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError, conflictError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import type { RebalModel } from "./types";

interface ModelRow {
  model_id: string;
  name: string;
  weights_json: string;
  cash_target_pct: number;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT m.model_id, m.name, m.weights_json, m.cash_target_pct, m.note,
                       m.created_by, u.initials, m.created_at, m.version
                  FROM rebal_models m
                  LEFT JOIN users u ON u.user_id = m.created_by`;

function toJson(r: ModelRow): RebalModel {
  let weights: Record<string, number> = {};
  try {
    const parsed = JSON.parse(r.weights_json) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const clean: Record<string, number> = {};
      for (const [k, v] of Object.entries(parsed)) {
        const n = Number(v);
        if (Number.isFinite(n)) clean[k.toUpperCase()] = n;
      }
      weights = clean;
    }
  } catch {
    weights = {};
  }
  return {
    modelId: r.model_id,
    name: r.name,
    weights,
    cashTargetPct: r.cash_target_pct,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

const weightsField = z
  .record(z.string().trim().min(1).max(20), z.number().finite().min(-100).max(100))
  .transform((rec) => {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(rec)) {
      const sym = k.trim().toUpperCase();
      if (sym) out[sym] = v;
    }
    return out;
  });

const validWeights = (weights: Record<string, number>, cashTargetPct: number) => {
  const net = Object.values(weights).reduce((acc, v) => acc + v, 0) + cashTargetPct;
  const gross = Object.values(weights).reduce((acc, v) => acc + Math.abs(v), 0);
  return net <= 100.01 && gross <= 300.01;
};

const createSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100),
    weights: weightsField,
    cashTargetPct: z.number().finite().min(0).max(100).default(0),
    note: z.string().trim().max(500).nullish(),
  })
  .refine((b) => validWeights(b.weights, b.cashTargetPct), "Net weights plus cash cannot exceed 100% and gross weight cannot exceed 300%.");

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(100).optional(),
    weights: weightsField.optional(),
    cashTargetPct: z.number().finite().min(0).max(100).optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const rebalApp = new Hono<AppEnv>();

// GET /api/rebal/models
rebalApp.get("/models", async (c) => {
  const { results } = await c.env.DB.prepare(`${SELECT} ORDER BY m.name COLLATE NOCASE`).all<ModelRow>();
  return c.json({ models: results.map(toJson) });
});

// POST /api/rebal/models
rebalApp.post("/models", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("rbl");
  const now = new Date().toISOString();
  const note = body.note || null;
  try {
    await writeWithAudit(db, {
      statements: [
        db
          .prepare(
            `INSERT INTO rebal_models (model_id, name, weights_json, cash_target_pct, note, created_by, created_at, version)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
          )
          .bind(id, body.name, JSON.stringify(body.weights), body.cashTargetPct, note, c.var.user.userId, now),
      ],
      audit: {
        userId: c.var.user.userId,
        feature: "rebal",
        action: "create",
        tableName: "rebal_models",
        recordId: id,
        after: {
          modelId: id,
          name: body.name,
          weights: body.weights,
          cashTargetPct: body.cashTargetPct,
          note,
        },
        requestId: c.var.requestId,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", `A rebalance model named "${body.name}" already exists.`);
    throw e;
  }
  const row = await db.prepare(`${SELECT} WHERE m.model_id = ?`).bind(id).first<ModelRow>();
  if (!row) throw new ApiError("internal", "Model was not saved.");
  return c.json({ model: toJson(row) }, 201);
});

// PATCH /api/rebal/models/:id
rebalApp.patch("/models/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchSchema);
  const db = c.env.DB;
  const beforeRow = await db.prepare(`${SELECT} WHERE m.model_id = ?`).bind(id).first<ModelRow>();
  if (!beforeRow) throw new ApiError("not_found", "No such rebalance model.");

  const before = toJson(beforeRow);
  if (before.version !== body.version) throw conflictError();
  const nextWeights = body.weights ?? before.weights;
  const nextCash = body.cashTargetPct ?? before.cashTargetPct;
  if (!validWeights(nextWeights, nextCash)) {
    throw new ApiError("bad_request", "Net weights plus cash cannot exceed 100% and gross weight cannot exceed 300%.");
  }

  const set: Record<string, string | number | null> = {};
  if (body.name !== undefined) set["name"] = body.name;
  if (body.weights !== undefined) set["weights_json"] = JSON.stringify(body.weights);
  if (body.cashTargetPct !== undefined) set["cash_target_pct"] = body.cashTargetPct;
  if (body.note !== undefined) set["note"] = body.note;

  try {
    await versionedUpdate(
      db,
      { table: "rebal_models", pkColumn: "model_id", id, expectedVersion: body.version, set },
      {
        userId: c.var.user.userId,
        feature: "rebal",
        action: "update",
        tableName: "rebal_models",
        recordId: id,
        before,
        after: { ...before, ...body, version: body.version + 1 },
        requestId: c.var.requestId,
      },
    );
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", "A rebalance model with that name already exists.");
    throw e;
  }
  const after = await db.prepare(`${SELECT} WHERE m.model_id = ?`).bind(id).first<ModelRow>();
  return c.json({ model: after ? toJson(after) : null });
});

// DELETE /api/rebal/models/:id
rebalApp.delete("/models/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE m.model_id = ?`).bind(id).first<ModelRow>();
  if (!before) throw new ApiError("not_found", "No such rebalance model.");
  await db.batch([
    db.prepare("DELETE FROM rebal_models WHERE model_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "rebal",
      action: "delete",
      tableName: "rebal_models",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
