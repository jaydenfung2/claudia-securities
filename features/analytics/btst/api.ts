import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource, safeJsonParse } from "../../../worker/db/crud";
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

const DEFAULT_CONFIG: BacktestConfig = {
  symbols: [],
  benchmark: "SPY",
  mode: "equal_weight",
  freq: "monthly",
  commissionBps: 5,
  slippageBps: 5,
};

const symbolSchema = z.string().trim().min(1).max(20).transform((s) => s.toUpperCase());

const configSchema = z.strictObject({
  symbols: z.array(symbolSchema).min(1).max(30).transform((arr) => [...new Set(arr)]),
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

export const btstApp = new Hono<AppEnv>();

mountCrudResource(btstApp, {
  basePath: "/strategies",
  listKey: "strategies",
  itemKey: "strategy",
  noun: "strategy",
  feature: "btst",
  table: "btst_strategies",
  pkColumn: "strategy_id",
  idPrefix: "bts",
  selectSql: SELECT,
  tableAlias: "s",
  orderBy: "s.name COLLATE NOCASE",
  toJson: (r: StrategyRow): SavedStrategy => ({
    strategyId: r.strategy_id,
    name: r.name,
    config: safeJsonParse<BacktestConfig>(r.config_json, DEFAULT_CONFIG),
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  }),
  createSchema,
  insertColumns: ["name", "config_json", "note"],
  toInsertValues: (body, { id }) => {
    const note = body.note || null;
    return {
      values: [body.name, JSON.stringify(body.config), note],
      auditAfter: { strategyId: id, name: body.name, config: body.config, note },
    };
  },
  createConflictMessage: (body) => `A strategy named "${body.name}" already exists.`,
  patch: {
    schema: patchSchema,
    toSet: (body) => {
      const set: Record<string, string | number | null> = {};
      if (body.name !== undefined) set["name"] = body.name;
      if (body.config !== undefined) set["config_json"] = JSON.stringify(body.config);
      if (body.note !== undefined) set["note"] = body.note;
      return set;
    },
    conflictMessage: "A strategy with that name already exists.",
  },
});
