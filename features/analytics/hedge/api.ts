import { Hono } from "hono";
import { z } from "zod";
import { newId, parseBody } from "../../../core/api/http";
import { auditStatement, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";

export const HEDGE_KINDS = ["beta_etf", "pair", "put", "collar", "put_spread"] as const;
export type HedgeKind = (typeof HEDGE_KINDS)[number];

export interface HedgeScenario {
  scenarioId: string;
  ticker: string | null;
  name: string;
  kind: HedgeKind;
  hedgeSymbol: string;
  notional: number;
  hedgeRatio: number;
  params: Record<string, unknown>;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

interface ScenarioRow {
  scenario_id: string;
  ticker: string | null;
  name: string;
  kind: HedgeKind;
  hedge_symbol: string;
  notional: number;
  hedge_ratio: number;
  params_json: string;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT s.scenario_id, s.ticker, s.name, s.kind, s.hedge_symbol, s.notional,
                       s.hedge_ratio, s.params_json, s.note, s.created_by, u.initials,
                       s.created_at, s.version
                  FROM hedge_scenarios s
                  LEFT JOIN users u ON u.user_id = s.created_by`;

function toJson(r: ScenarioRow): HedgeScenario {
  let params: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(r.params_json) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) params = parsed as Record<string, unknown>;
  } catch {
    params = {};
  }
  return {
    scenarioId: r.scenario_id,
    ticker: r.ticker,
    name: r.name,
    kind: r.kind,
    hedgeSymbol: r.hedge_symbol,
    notional: r.notional,
    hedgeRatio: r.hedge_ratio,
    params,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

const createSchema = z.strictObject({
  ticker: z
    .string()
    .trim()
    .max(20)
    .transform((s) => (s === "" ? null : s.toUpperCase()))
    .nullish(),
  name: z.string().trim().min(1).max(160),
  kind: z.enum(HEDGE_KINDS),
  hedgeSymbol: z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()),
  notional: z.number().finite().positive(),
  hedgeRatio: z.number().finite(),
  params: z.record(z.string(), z.unknown()).default({}),
  note: z.string().trim().max(1000).nullish(),
});

export const hedgeApp = new Hono<AppEnv>();

// GET /api/hedge/scenarios?ticker=
hedgeApp.get("/scenarios", async (c) => {
  const ticker = (c.req.query("ticker") ?? "").trim().toUpperCase();
  const stmt = ticker
    ? c.env.DB.prepare(`${SELECT} WHERE s.ticker = ? ORDER BY s.created_at DESC LIMIT 200`).bind(ticker)
    : c.env.DB.prepare(`${SELECT} ORDER BY s.created_at DESC LIMIT 200`);
  const { results } = await stmt.all<ScenarioRow>();
  return c.json({ scenarios: results.map(toJson) });
});

// POST /api/hedge/scenarios
hedgeApp.post("/scenarios", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("hdg");
  const now = new Date().toISOString();
  const ticker = body.ticker ?? null;
  const note = body.note || null;
  const paramsJson = JSON.stringify(body.params);
  if (paramsJson.length > 8192) throw new ApiError("bad_request", "params too large.");

  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO hedge_scenarios (scenario_id, ticker, name, kind, hedge_symbol, notional, hedge_ratio, params_json, note, created_by, created_at, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .bind(id, ticker, body.name, body.kind, body.hedgeSymbol, body.notional, body.hedgeRatio, paramsJson, note, c.var.user.userId, now),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "hedge",
      action: "create",
      tableName: "hedge_scenarios",
      recordId: id,
      after: { scenarioId: id, ticker, name: body.name, kind: body.kind, hedgeSymbol: body.hedgeSymbol, notional: body.notional, hedgeRatio: body.hedgeRatio },
      requestId: c.var.requestId,
    },
  });
  const row = await db.prepare(`${SELECT} WHERE s.scenario_id = ?`).bind(id).first<ScenarioRow>();
  if (!row) throw new ApiError("internal", "Scenario was not saved.");
  return c.json({ scenario: toJson(row) }, 201);
});

// DELETE /api/hedge/scenarios/:id
hedgeApp.delete("/scenarios/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE s.scenario_id = ?`).bind(id).first<ScenarioRow>();
  if (!before) throw new ApiError("not_found", "No such scenario.");
  await db.batch([
    db.prepare("DELETE FROM hedge_scenarios WHERE scenario_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "hedge",
      action: "delete",
      tableName: "hedge_scenarios",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
