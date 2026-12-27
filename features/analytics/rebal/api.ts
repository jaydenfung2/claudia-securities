import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource, safeJsonParse } from "../../../worker/db/crud";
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

function parseWeights(raw: string): Record<string, number> {
  const parsed = safeJsonParse<unknown>(raw, null);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(parsed)) {
    const n = Number(v);
    if (Number.isFinite(n)) clean[k.toUpperCase()] = n;
  }
  return clean;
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

const WEIGHTS_ERROR = "Net weights plus cash cannot exceed 100% and gross weight cannot exceed 300%.";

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
  .refine((b) => validWeights(b.weights, b.cashTargetPct), WEIGHTS_ERROR);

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

mountCrudResource(rebalApp, {
  basePath: "/models",
  listKey: "models",
  itemKey: "model",
  noun: "rebalance model",
  nounTitle: "Model",
  feature: "rebal",
  table: "rebal_models",
  pkColumn: "model_id",
  idPrefix: "rbl",
  selectSql: SELECT,
  tableAlias: "m",
  orderBy: "m.name COLLATE NOCASE",
  toJson: (r: ModelRow): RebalModel => ({
    modelId: r.model_id,
    name: r.name,
    weights: parseWeights(r.weights_json),
    cashTargetPct: r.cash_target_pct,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  }),
  createSchema,
  insertColumns: ["name", "weights_json", "cash_target_pct", "note"],
  toInsertValues: (body, { id }) => {
    const note = body.note || null;
    return {
      values: [body.name, JSON.stringify(body.weights), body.cashTargetPct, note],
      auditAfter: { modelId: id, name: body.name, weights: body.weights, cashTargetPct: body.cashTargetPct, note },
    };
  },
  createConflictMessage: (body) => `A rebalance model named "${body.name}" already exists.`,
  patch: {
    schema: patchSchema,
    validate: (before, body) => {
      if (before.version !== body.version) throw conflictError();
      if (!validWeights(body.weights ?? before.weights, body.cashTargetPct ?? before.cashTargetPct)) {
        throw new ApiError("bad_request", WEIGHTS_ERROR);
      }
    },
    toSet: (body) => {
      const set: Record<string, string | number | null> = {};
      if (body.name !== undefined) set["name"] = body.name;
      if (body.weights !== undefined) set["weights_json"] = JSON.stringify(body.weights);
      if (body.cashTargetPct !== undefined) set["cash_target_pct"] = body.cashTargetPct;
      if (body.note !== undefined) set["note"] = body.note;
      return set;
    },
    conflictMessage: "A rebalance model with that name already exists.",
  },
});
