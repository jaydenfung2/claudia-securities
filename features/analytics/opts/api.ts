import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource, safeJsonParse } from "../../../worker/db/crud";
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

const createSchema = z.strictObject({
  ticker: z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()),
  name: z.string().trim().min(1).max(160),
  spot: z.number().finite().positive(),
  expiry: z.string().trim().max(20).nullish(),
  legs: z
    .array(
      z.strictObject({
        side: z.enum(["buy", "sell"]),
        kind: z.enum(["call", "put"]),
        strike: z.number().finite().positive(),
        qty: z.number().int().min(1).max(10000),
        premium: z.number().finite().min(0),
        iv: z.number().finite().min(0).max(5).default(0.3),
      }),
    )
    .min(1)
    .max(6),
  note: z.string().trim().max(1000).nullish(),
});

export const optsApp = new Hono<AppEnv>();

mountCrudResource(optsApp, {
  basePath: "/strategies",
  listKey: "strategies",
  itemKey: "strategy",
  noun: "strategy",
  feature: "opts",
  table: "opts_strategies",
  pkColumn: "strategy_id",
  idPrefix: "opt",
  selectSql: SELECT,
  tableAlias: "s",
  orderBy: "s.created_at DESC",
  limit: 200,
  listFilter: (c) => {
    const ticker = (c.req.query("ticker") ?? "").trim().toUpperCase();
    return ticker ? { whereSql: "s.ticker = ?", binds: [ticker] } : {};
  },
  toJson: (r: StrategyRow): OptsStrategy => ({
    strategyId: r.strategy_id,
    ticker: r.ticker,
    name: r.name,
    spot: r.spot,
    expiry: r.expiry,
    legs: safeJsonParse<OptionLeg[]>(r.legs_json, [], Array.isArray),
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  }),
  createSchema,
  insertColumns: ["ticker", "name", "spot", "expiry", "legs_json", "note"],
  toInsertValues: (body, { id }) => ({
    values: [body.ticker, body.name, body.spot, body.expiry || null, JSON.stringify(body.legs), body.note || null],
    auditAfter: { strategyId: id, ticker: body.ticker, name: body.name, spot: body.spot, legs: body.legs },
  }),
});
