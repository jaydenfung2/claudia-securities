import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource, safeJsonParse } from "../../../worker/db/crud";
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

const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const toJson = (r: ScenarioRow): HedgeScenario => ({
  scenarioId: r.scenario_id,
  ticker: r.ticker,
  name: r.name,
  kind: r.kind,
  hedgeSymbol: r.hedge_symbol,
  notional: r.notional,
  hedgeRatio: r.hedge_ratio,
  params: safeJsonParse<Record<string, unknown>>(r.params_json, {}, isPlainObj),
  note: r.note,
  createdBy: r.initials ?? r.created_by,
  createdAt: r.created_at,
  version: r.version,
});

const createSchema = z.strictObject({
  ticker: z.string().trim().max(20).transform((s) => (s === "" ? null : s.toUpperCase())).nullish(),
  name: z.string().trim().min(1).max(160),
  kind: z.enum(HEDGE_KINDS),
  hedgeSymbol: z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()),
  notional: z.number().finite().positive(),
  hedgeRatio: z.number().finite(),
  params: z.record(z.string(), z.unknown()).default({}),
  note: z.string().trim().max(1000).nullish(),
});

export const hedgeApp = new Hono<AppEnv>();

mountCrudResource(hedgeApp, {
  basePath: "/scenarios",
  listKey: "scenarios",
  itemKey: "scenario",
  noun: "scenario",
  feature: "hedge",
  table: "hedge_scenarios",
  pkColumn: "scenario_id",
  idPrefix: "hdg",
  selectSql: SELECT,
  tableAlias: "s",
  orderBy: "s.created_at DESC",
  limit: 200,
  listFilter: (c) => {
    const ticker = (c.req.query("ticker") ?? "").trim().toUpperCase();
    return ticker ? { whereSql: "s.ticker = ?", binds: [ticker] } : {};
  },
  toJson,
  createSchema,
  insertColumns: ["ticker", "name", "kind", "hedge_symbol", "notional", "hedge_ratio", "params_json", "note"],
  toInsertValues: (body, { id }) => {
    const paramsJson = JSON.stringify(body.params);
    if (paramsJson.length > 8192) throw new ApiError("bad_request", "params too large.");
    const ticker = body.ticker ?? null;
    const note = body.note || null;
    return {
      values: [ticker, body.name, body.kind, body.hedgeSymbol, body.notional, body.hedgeRatio, paramsJson, note],
      auditAfter: { scenarioId: id, ticker, name: body.name, kind: body.kind, hedgeSymbol: body.hedgeSymbol, notional: body.notional, hedgeRatio: body.hedgeRatio },
    };
  },
});
