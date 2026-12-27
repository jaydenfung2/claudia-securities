import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource, safeJsonParse } from "../../../worker/db/crud";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import type { MonList } from "./types";

interface ListRow {
  list_id: string;
  name: string;
  symbols_json: string;
  is_shared: number;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT l.list_id, l.name, l.symbols_json, l.is_shared, l.note,
                       l.created_by, u.initials, l.created_at, l.version
                  FROM mon_lists l
                  LEFT JOIN users u ON u.user_id = l.created_by`;

const symbolsField = z
  .array(z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()))
  .min(1)
  .max(50)
  .transform((arr) => [...new Set(arr)]);

const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  symbols: symbolsField,
  isShared: z.boolean().optional(),
  note: z.string().trim().max(500).nullish(),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(100).optional(),
    symbols: symbolsField.optional(),
    isShared: z.boolean().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const monApp = new Hono<AppEnv>();

mountCrudResource(monApp, {
  basePath: "/lists",
  listKey: "lists",
  itemKey: "list",
  noun: "watchlist",
  feature: "mon",
  table: "mon_lists",
  pkColumn: "list_id",
  idPrefix: "mon",
  selectSql: SELECT,
  tableAlias: "l",
  orderBy: "l.name COLLATE NOCASE",
  listFilter: (c) => ({ whereSql: "l.is_shared = 1 OR l.created_by = ?", binds: [c.var.user.userId] }),
  authorizeMutation: (row, userId, action) => {
    if (row.is_shared === 0 && row.created_by !== userId) {
      throw new ApiError(
        "forbidden",
        `You cannot ${action === "delete" ? "delete" : "modify"} another user's private watchlist.`,
      );
    }
  },
  toJson: (r: ListRow): MonList => ({
    listId: r.list_id,
    name: r.name,
    symbols: safeJsonParse<unknown[]>(r.symbols_json, [], Array.isArray).map(String),
    isShared: r.is_shared === 1,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  }),
  createSchema,
  insertColumns: ["name", "symbols_json", "is_shared", "note"],
  toInsertValues: (body, { id }) => {
    const isShared = body.isShared ?? true;
    const note = body.note || null;
    return {
      values: [body.name, JSON.stringify(body.symbols), isShared ? 1 : 0, note],
      auditAfter: { listId: id, name: body.name, symbols: body.symbols, isShared, note },
    };
  },
  createConflictMessage: (body) => `A watchlist named "${body.name}" already exists.`,
  patch: {
    schema: patchSchema,
    toSet: (body) => {
      const set: Record<string, string | number | null> = {};
      if (body.name !== undefined) set["name"] = body.name;
      if (body.symbols !== undefined) set["symbols_json"] = JSON.stringify(body.symbols);
      if (body.isShared !== undefined) set["is_shared"] = body.isShared ? 1 : 0;
      if (body.note !== undefined) set["note"] = body.note;
      return set;
    },
    conflictMessage: "A watchlist with that name already exists.",
  },
});
