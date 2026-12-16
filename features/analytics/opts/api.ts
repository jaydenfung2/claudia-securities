import { Hono } from "hono";
import { z } from "zod";
import { newId, parseBody } from "../../../core/api/http";
import { auditStatement, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";

export interface OptionLeg {
  side: "buy" | "sell";
  kind: "call" | "put";
  strike: number;
  qty: number;
  premium: number;
  iv: number;
}

export interface OptsStrategy {
  strategyId: string;
  ticker: string;
  name: string;
  spot: number;
  expiry: string | null;
  legs: OptionLeg[];
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

interface StrategyRow {
  strategy_id: string;
  ticker: string;
  name: string;
  spot: number;
  expiry: string | null;
  legs_json: string;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT s.strategy_id, s.ticker, s.name, s.spot, s.expiry, s.legs_json, s.note,
                       s.created_by, u.initials, s.created_at, s.version
                  FROM opts_strategies s
                  LEFT JOIN users u ON u.user_id = s.created_by`;

function toJson(r: StrategyRow): OptsStrategy {
  let legs: OptionLeg[] = [];
  try {
    const parsed = JSON.parse(r.legs_json) as unknown;
    if (Array.isArray(parsed)) legs = parsed as OptionLeg[];
  } catch {
    legs = [];
  }
  return {
    strategyId: r.strategy_id,
    ticker: r.ticker,
    name: r.name,
    spot: r.spot,
    expiry: r.expiry,
    legs,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

const legSchema = z.strictObject({
  side: z.enum(["buy", "sell"]),
  kind: z.enum(["call", "put"]),
  strike: z.number().finite().positive(),
  qty: z.number().int().min(1).max(10000),
  premium: z.number().finite().min(0),
  iv: z.number().finite().min(0).max(5).default(0.3),
});

const createSchema = z.strictObject({
  ticker: z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()),
  name: z.string().trim().min(1).max(160),
  spot: z.number().finite().positive(),
  expiry: z.string().trim().max(20).nullish(),
  legs: z.array(legSchema).min(1).max(6),
  note: z.string().trim().max(1000).nullish(),
});

export const optsApp = new Hono<AppEnv>();

// GET /api/opts/strategies?ticker=
optsApp.get("/strategies", async (c) => {
  const ticker = (c.req.query("ticker") ?? "").trim().toUpperCase();
  const stmt = ticker
    ? c.env.DB.prepare(`${SELECT} WHERE s.ticker = ? ORDER BY s.created_at DESC LIMIT 200`).bind(ticker)
    : c.env.DB.prepare(`${SELECT} ORDER BY s.created_at DESC LIMIT 200`);
  const { results } = await stmt.all<StrategyRow>();
  return c.json({ strategies: results.map(toJson) });
});

// POST /api/opts/strategies
optsApp.post("/strategies", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("opt");
  const now = new Date().toISOString();
  const expiry = body.expiry || null;
  const note = body.note || null;
  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO opts_strategies (strategy_id, ticker, name, spot, expiry, legs_json, note, created_by, created_at, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .bind(id, body.ticker, body.name, body.spot, expiry, JSON.stringify(body.legs), note, c.var.user.userId, now),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "opts",
      action: "create",
      tableName: "opts_strategies",
      recordId: id,
      after: { strategyId: id, ticker: body.ticker, name: body.name, spot: body.spot, legs: body.legs },
      requestId: c.var.requestId,
    },
  });
  const row = await db.prepare(`${SELECT} WHERE s.strategy_id = ?`).bind(id).first<StrategyRow>();
  if (!row) throw new ApiError("internal", "Strategy was not saved.");
  return c.json({ strategy: toJson(row) }, 201);
});

// DELETE /api/opts/strategies/:id
optsApp.delete("/strategies/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE s.strategy_id = ?`).bind(id).first<StrategyRow>();
  if (!before) throw new ApiError("not_found", "No such strategy.");
  await db.batch([
    db.prepare("DELETE FROM opts_strategies WHERE strategy_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "opts",
      action: "delete",
      tableName: "opts_strategies",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
