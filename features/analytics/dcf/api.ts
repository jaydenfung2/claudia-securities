import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource, safeJsonParse } from "../../../worker/db/crud";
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

const DEFAULT_ASSUMPTIONS: DcfAssumptions = {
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
  symbol: z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()),
  name: z.string().trim().min(1).max(120),
  assumptions: assumptionsSchema,
  note: z.string().trim().max(1000).nullish(),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    symbol: z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()).optional(),
    name: z.string().trim().min(1).max(120).optional(),
    assumptions: assumptionsSchema.optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const dcfApp = new Hono<AppEnv>();

mountCrudResource(dcfApp, {
  basePath: "/models",
  listKey: "models",
  itemKey: "model",
  noun: "DCF model",
  nounTitle: "Model",
  feature: "dcf",
  table: "dcf_models",
  pkColumn: "model_id",
  idPrefix: "dcf",
  selectSql: SELECT,
  tableAlias: "m",
  orderBy: "m.created_at DESC",
  listFilter: (c) => {
    const sym = c.req.query("symbol")?.trim().toUpperCase();
    return sym ? { whereSql: "m.symbol = ?", binds: [sym] } : {};
  },
  toJson: (r: ModelRow): SavedDcfModel => ({
    modelId: r.model_id,
    symbol: r.symbol,
    name: r.name,
    assumptions: safeJsonParse<DcfAssumptions>(r.assumptions_json, DEFAULT_ASSUMPTIONS),
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  }),
  createSchema,
  insertColumns: ["symbol", "name", "assumptions_json", "note"],
  toInsertValues: (body, { id }) => {
    const note = body.note ? body.note : null;
    return {
      values: [body.symbol, body.name, JSON.stringify(body.assumptions), note],
      auditAfter: { modelId: id, symbol: body.symbol, name: body.name, assumptions: body.assumptions, note },
    };
  },
  patch: {
    schema: patchSchema,
    toSet: (body) => {
      const set: Record<string, string | number | null> = {};
      if (body.symbol !== undefined) set["symbol"] = body.symbol;
      if (body.name !== undefined) set["name"] = body.name;
      if (body.assumptions !== undefined) set["assumptions_json"] = JSON.stringify(body.assumptions);
      if (body.note !== undefined) set["note"] = body.note;
      return set;
    },
  },
});
