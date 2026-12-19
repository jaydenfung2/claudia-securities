import { Hono } from "hono";
import { z } from "zod";
import { newId, parseBody } from "../../../core/api/http";
import { auditStatement, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import type { DcfAssumptions, SavedDcfModel } from "./types";

interface ModelRow {
  model_id: string;
  symbol: string;
  name: string;
  assumptions_json: string;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT m.model_id, m.symbol, m.name, m.assumptions_json, m.note,
                       m.created_by, u.initials, m.created_at, m.version
                  FROM dcf_models m
                  LEFT JOIN users u ON u.user_id = m.created_by`;

const assumptionsSchema = z.strictObject({
  years: z.union([z.literal(5), z.literal(10)]),
  revenueGrowthPct: z.number().finite().min(-80).max(200),
  ebitMarginPct: z.number().finite().min(-100).max(95),
  taxRatePct: z.number().finite().min(0).max(60),
  daPctOfRev: z.number().finite().min(0).max(50),
  capexPctOfRev: z.number().finite().min(0).max(100),
  nwcPctOfRevDelta: z.number().finite().min(-50).max(50),
  waccPct: z.number().finite().min(0.5).max(50),
  terminalGrowthPct: z.number().finite().min(-5).max(15),
  exitEvEbitdaMultiple: z.number().finite().min(0).max(150),
  cash: z.number().finite().min(0),
  totalDebt: z.number().finite().min(0),
  dilutedShares: z.number().finite().positive(),
  baseRevenue: z.number().finite().positive(),
  baseEbitda: z.number().finite(),
  currentPrice: z.number().finite().positive().nullable().optional(),
  riskFreePct: z.number().finite().min(0).max(25).optional(),
  beta: z.number().finite().min(-2).max(6).optional(),
  erpPct: z.number().finite().min(0).max(20).optional(),
  preTaxCostOfDebtPct: z.number().finite().min(0).max(30).optional(),
});

const createSchema = z.strictObject({
  symbol: z
    .string()
    .trim()
    .min(1)
    .max(20)
    .transform((s) => s.toUpperCase()),
  name: z.string().trim().min(1).max(120),
  assumptions: assumptionsSchema,
  note: z.string().trim().max(1000).nullish(),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    symbol: z
      .string()
      .trim()
      .min(1)
      .max(20)
      .transform((s) => s.toUpperCase())
      .optional(),
    name: z.string().trim().min(1).max(120).optional(),
    assumptions: assumptionsSchema.optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

function toJson(r: ModelRow): SavedDcfModel {
  let assumptions: DcfAssumptions;
  try {
    assumptions = JSON.parse(r.assumptions_json) as DcfAssumptions;
  } catch {
    assumptions = {
      years: 5,
      revenueGrowthPct: 0,
      ebitMarginPct: 0,
      taxRatePct: 21,
      daPctOfRev: 4,
      capexPctOfRev: 4,
      nwcPctOfRevDelta: 1,
      waccPct: 9,
      terminalGrowthPct: 2.5,
      exitEvEbitdaMultiple: 14,
      cash: 0,
      totalDebt: 0,
      dilutedShares: 1,
      baseRevenue: 1,
      baseEbitda: 0,
    };
  }
  return {
    modelId: r.model_id,
    symbol: r.symbol,
    name: r.name,
    assumptions,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

export const dcfApp = new Hono<AppEnv>();

// GET /api/dcf/models[?symbol=NVDA]
dcfApp.get("/models", async (c) => {
  const rawSym = c.req.query("symbol")?.trim().toUpperCase();
  if (rawSym) {
    const { results } = await c.env.DB.prepare(`${SELECT} WHERE m.symbol = ? ORDER BY m.created_at DESC`)
      .bind(rawSym)
      .all<ModelRow>();
    return c.json({ models: results.map(toJson) });
  }
  const { results } = await c.env.DB.prepare(`${SELECT} ORDER BY m.created_at DESC`).all<ModelRow>();
  return c.json({ models: results.map(toJson) });
});

// POST /api/dcf/models
dcfApp.post("/models", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("dcf");
  const now = new Date().toISOString();
  const note = body.note ? body.note : null;

  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO dcf_models (model_id, symbol, name, assumptions_json, note, created_by, created_at, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .bind(id, body.symbol, body.name, JSON.stringify(body.assumptions), note, c.var.user.userId, now),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "dcf",
      action: "create",
      tableName: "dcf_models",
      recordId: id,
      after: { modelId: id, symbol: body.symbol, name: body.name, assumptions: body.assumptions, note },
      requestId: c.var.requestId,
    },
  });

  const row = await db.prepare(`${SELECT} WHERE m.model_id = ?`).bind(id).first<ModelRow>();
  if (!row) throw new ApiError("internal", "Model was not saved.");
  return c.json({ model: toJson(row) }, 201);
});

// PATCH /api/dcf/models/:id
dcfApp.patch("/models/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE m.model_id = ?`).bind(id).first<ModelRow>();
  if (!before) throw new ApiError("not_found", "No such DCF model.");

  const set: Record<string, string | number | null> = {};
  if (body.symbol !== undefined) set["symbol"] = body.symbol;
  if (body.name !== undefined) set["name"] = body.name;
  if (body.assumptions !== undefined) set["assumptions_json"] = JSON.stringify(body.assumptions);
  if (body.note !== undefined) set["note"] = body.note;

  await versionedUpdate(
    db,
    { table: "dcf_models", pkColumn: "model_id", id, expectedVersion: body.version, set },
    {
      userId: c.var.user.userId,
      feature: "dcf",
      action: "update",
      tableName: "dcf_models",
      recordId: id,
      before: toJson(before),
      after: { ...toJson(before), ...body, version: body.version + 1 },
      requestId: c.var.requestId,
    },
  );

  const after = await db.prepare(`${SELECT} WHERE m.model_id = ?`).bind(id).first<ModelRow>();
  return c.json({ model: after ? toJson(after) : null });
});

// DELETE /api/dcf/models/:id
dcfApp.delete("/models/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE m.model_id = ?`).bind(id).first<ModelRow>();
  if (!before) throw new ApiError("not_found", "No such DCF model.");

  await db.batch([
    db.prepare("DELETE FROM dcf_models WHERE model_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "dcf",
      action: "delete",
      tableName: "dcf_models",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
