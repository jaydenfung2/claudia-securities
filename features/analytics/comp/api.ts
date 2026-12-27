import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource, safeJsonParse } from "../../../worker/db/crud";
import type { AppEnv } from "../../../worker/types";

export interface CompGroup {
  groupId: string;
  name: string;
  anchorTicker: string | null;
  symbols: string[];
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

interface GroupRow {
  group_id: string;
  name: string;
  anchor_ticker: string | null;
  symbols_json: string;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT g.group_id, g.name, g.anchor_ticker, g.symbols_json, g.note,
                       g.created_by, u.initials, g.created_at, g.version
                  FROM comp_groups g
                  LEFT JOIN users u ON u.user_id = g.created_by`;

const toJson = (r: GroupRow): CompGroup => ({
  groupId: r.group_id,
  name: r.name,
  anchorTicker: r.anchor_ticker,
  symbols: safeJsonParse<unknown[]>(r.symbols_json, [], Array.isArray).map(String),
  note: r.note,
  createdBy: r.initials ?? r.created_by,
  createdAt: r.created_at,
  version: r.version,
});

const symbolsField = z
  .array(z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()))
  .min(1)
  .max(20)
  .transform((arr) => [...new Set(arr)]);

const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  anchorTicker: z.string().trim().max(20).transform((s) => (s === "" ? null : s.toUpperCase())).nullish(),
  symbols: symbolsField,
  note: z.string().trim().max(500).nullish(),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(100).optional(),
    anchorTicker: z.string().trim().max(20).transform((s) => (s === "" ? null : s.toUpperCase())).nullable().optional(),
    symbols: symbolsField.optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const compApp = new Hono<AppEnv>();

mountCrudResource(compApp, {
  basePath: "/groups",
  listKey: "groups",
  itemKey: "group",
  noun: "peer group",
  nounTitle: "Group",
  feature: "comp",
  table: "comp_groups",
  pkColumn: "group_id",
  idPrefix: "cmp",
  selectSql: SELECT,
  tableAlias: "g",
  orderBy: "g.name COLLATE NOCASE",
  toJson,
  createSchema,
  insertColumns: ["name", "anchor_ticker", "symbols_json", "note"],
  toInsertValues: (body, { id }) => {
    const anchor = body.anchorTicker ?? null;
    const note = body.note || null;
    return {
      values: [body.name, anchor, JSON.stringify(body.symbols), note],
      auditAfter: { groupId: id, name: body.name, anchorTicker: anchor, symbols: body.symbols, note },
    };
  },
  createConflictMessage: (body) => `A peer group named "${body.name}" already exists.`,
  patch: {
    schema: patchSchema,
    toSet: (body) => {
      const set: Record<string, string | number | null> = {};
      if (body.name !== undefined) set["name"] = body.name;
      if (body.anchorTicker !== undefined) set["anchor_ticker"] = body.anchorTicker;
      if (body.symbols !== undefined) set["symbols_json"] = JSON.stringify(body.symbols);
      if (body.note !== undefined) set["note"] = body.note;
      return set;
    },
    conflictMessage: "A peer group with that name already exists.",
  },
});
