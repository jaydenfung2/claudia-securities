import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource, safeJsonParse } from "../../../worker/db/crud";
import type { AppEnv } from "../../../worker/types";
import { SCREEN_FIELD_KEYS, SCREEN_OPS, type FactorWeights, type SavedScreen, type ScreenRule } from "./types";

interface ScreenRow {
  screen_id: string;
  name: string;
  rules_json: string;
  weights_json: string | null;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT s.screen_id, s.name, s.rules_json, s.weights_json, s.note,
                       s.created_by, u.initials, s.created_at, s.version
                  FROM eqs_screens s
                  LEFT JOIN users u ON u.user_id = s.created_by`;

const isObj = (v: unknown): v is FactorWeights => typeof v === "object" && v !== null;

const rulesField = z
  .array(
    z
      .strictObject({
        id: z.string().trim().min(1).max(64).optional(),
        field: z.enum(SCREEN_FIELD_KEYS),
        op: z.enum(SCREEN_OPS),
        value: z.number().finite(),
        valueTo: z.number().finite().nullish(),
      })
      .refine(
        (r) => r.op !== "between" || (r.valueTo !== undefined && r.valueTo !== null),
        "Between rules require an upper bound (valueTo).",
      ),
  )
  .max(25);

const weightsSchema = z.strictObject({
  value: z.number().finite().min(0).max(1000),
  quality: z.number().finite().min(0).max(1000),
  growth: z.number().finite().min(0).max(1000),
  momentum: z.number().finite().min(0).max(1000),
  lowVol: z.number().finite().min(0).max(1000),
});

const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  rules: rulesField,
  weights: weightsSchema.nullish(),
  note: z.string().trim().max(500).nullish(),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(100).optional(),
    rules: rulesField.optional(),
    weights: weightsSchema.nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const eqsApp = new Hono<AppEnv>();

mountCrudResource(eqsApp, {
  basePath: "/screens",
  listKey: "screens",
  itemKey: "screen",
  noun: "saved screen",
  nounTitle: "Screen",
  feature: "eqs",
  table: "eqs_screens",
  pkColumn: "screen_id",
  idPrefix: "eqs",
  selectSql: SELECT,
  tableAlias: "s",
  orderBy: "s.name COLLATE NOCASE",
  toJson: (r: ScreenRow): SavedScreen => ({
    screenId: r.screen_id,
    name: r.name,
    rules: safeJsonParse<ScreenRule[]>(r.rules_json, [], Array.isArray),
    weights: r.weights_json ? safeJsonParse<FactorWeights | null>(r.weights_json, null, isObj) : null,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  }),
  createSchema,
  insertColumns: ["name", "rules_json", "weights_json", "note"],
  toInsertValues: (body, { id }) => {
    const note = body.note ? body.note : null;
    return {
      values: [body.name, JSON.stringify(body.rules), body.weights ? JSON.stringify(body.weights) : null, note],
      auditAfter: { screenId: id, name: body.name, rules: body.rules, weights: body.weights ?? null, note },
    };
  },
  createConflictMessage: (body) => `A screen named "${body.name}" already exists.`,
  patch: {
    schema: patchSchema,
    toSet: (body) => {
      const set: Record<string, string | number | null> = {};
      if (body.name !== undefined) set["name"] = body.name;
      if (body.rules !== undefined) set["rules_json"] = JSON.stringify(body.rules);
      if (body.weights !== undefined) set["weights_json"] = body.weights === null ? null : JSON.stringify(body.weights);
      if (body.note !== undefined) set["note"] = body.note;
      return set;
    },
    conflictMessage: "A screen with that name already exists.",
  },
});
