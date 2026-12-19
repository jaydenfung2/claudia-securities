import { Hono } from "hono";
import { z } from "zod";
import { isUniqueViolation, newId, parseBody } from "../../../core/api/http";
import { auditStatement, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import { BACKTEST_MODES, REBAL_FREQS, type BacktestConfig, type SavedStrategy } from "./types";

interface StrategyRow {
  strategy_id: string;
  name: string;
  config_json: string;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT s.strategy_id, s.name, s.config_json, s.note,
                       s.created_by, u.initials, s.created_at, s.version
                  FROM btst_strategies s
                  LEFT JOIN users u ON u.user_id = s.created_by`;

const symbolSchema = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .transform((s) => s.toUpperCase());

const configSchema = z.strictObject({
  symbols: z
    .array(symbolSchema)
    .min(1)
    .max(30)
    .transform((arr) => [...new Set(arr)]),
  benchmark: symbolSchema,
  mode: z.enum(BACKTEST_MODES),
  freq: z.enum(REBAL_FREQS),
  commissionBps: z.number().finite().min(0).max(500),
  slippageBps: z.number().finite().min(0).max(500),
  weights: z.record(z.string(), z.number().finite().min(0).max(100)).optional(),
  lookbackDays: z.number().int().min(2).max(1260).optional(),
  volWindow: z.number().int().min(5).max(1260).optional(),
  maWindow: z.number().int().min(2).max(1260).optional(),
  topN: z.number().int().min(1).max(30).optional(),
  riskFreeRatePct: z.number().finite().min(-10).max(30).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  config: configSchema,
  note: z.string().trim().max(500).nullish(),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(100).optional(),
    config: configSchema.optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

function toJson(r: StrategyRow): SavedStrategy {
  let config: BacktestConfig;
  try {
    config = JSON.parse(r.config_json) as BacktestConfig;
  } catch {
    config = {
      symbols: [],
      benchmark: "SPY",
      mode: "equal_weight",
      freq: "monthly",
      commissionBps: 5,
      slippageBps: 5,
    };
  }
  return {
    strategyId: r.strategy_id,
    name: r.name,
    config,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

export const btstApp = new Hono<AppEnv>();

// GET /api/btst/strategies
btstApp.get("/strategies", async (c) => {
  const { results } = await c.env.DB.prepare(`${SELECT} ORDER BY s.name COLLATE NOCASE`).all<StrategyRow>();
  return c.json({ strategies: results.map(toJson) });
});

// POST /api/btst/strategies
btstApp.post("/strategies", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("bts");
  const now = new Date().toISOString();
  const note = body.note || null;
  try {
    await writeWithAudit(db, {
      statements: [
        db
          .prepare(
            `INSERT INTO btst_strategies (strategy_id, name, config_json, note, created_by, created_at, version)
             VALUES (?, ?, ?, ?, ?, ?, 1)`,
          )
          .bind(id, body.name, JSON.stringify(body.config), note, c.var.user.userId, now),
      ],
      audit: {
        userId: c.var.user.userId,
        feature: "btst",
        action: "create",
        tableName: "btst_strategies",
        recordId: id,
        after: { strategyId: id, name: body.name, config: body.config, note },
        requestId: c.var.requestId,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", `A strategy named "${body.name}" already exists.`);
    throw e;
  }
  const row = await db.prepare(`${SELECT} WHERE s.strategy_id = ?`).bind(id).first<StrategyRow>();
  if (!row) throw new ApiError("internal", "Strategy was not saved.");
  return c.json({ strategy: toJson(row) }, 201);
});

// PATCH /api/btst/strategies/:id
btstApp.patch("/strategies/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE s.strategy_id = ?`).bind(id).first<StrategyRow>();
  if (!before) throw new ApiError("not_found", "No such strategy.");

  const set: Record<string, string | number | null> = {};
  if (body.name !== undefined) set["name"] = body.name;
  if (body.config !== undefined) set["config_json"] = JSON.stringify(body.config);
  if (body.note !== undefined) set["note"] = body.note;

  try {
    await versionedUpdate(
      db,
      { table: "btst_strategies", pkColumn: "strategy_id", id, expectedVersion: body.version, set },
      {
        userId: c.var.user.userId,
        feature: "btst",
        action: "update",
        tableName: "btst_strategies",
        recordId: id,
        before: toJson(before),
        after: { ...toJson(before), ...body, version: body.version + 1 },
        requestId: c.var.requestId,
      },
    );
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", "A strategy with that name already exists.");
    throw e;
  }
  const after = await db.prepare(`${SELECT} WHERE s.strategy_id = ?`).bind(id).first<StrategyRow>();
  return c.json({ strategy: after ? toJson(after) : null });
});

// DELETE /api/btst/strategies/:id
btstApp.delete("/strategies/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE s.strategy_id = ?`).bind(id).first<StrategyRow>();
  if (!before) throw new ApiError("not_found", "No such strategy.");
  await db.batch([
    db.prepare("DELETE FROM btst_strategies WHERE strategy_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "btst",
      action: "delete",
      tableName: "btst_strategies",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
