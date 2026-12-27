import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource } from "../../../worker/db/crud";
import type { AppEnv } from "../../../worker/types";
import type { OwnWatch } from "./types";

interface WatchRow {
  watch_id: string;
  holder_name: string;
  cik: string | null;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT w.watch_id, w.holder_name, w.cik, w.note,
                       w.created_by, u.initials, w.created_at, w.version
                  FROM own_watches w
                  LEFT JOIN users u ON u.user_id = w.created_by`;

const createSchema = z.strictObject({
  holderName: z.string().trim().min(1).max(160),
  cik: z.string().trim().max(20).transform((s) => (s === "" ? null : s)).nullish(),
  note: z.string().trim().max(500).transform((s) => (s === "" ? null : s)).nullish(),
});

export const ownApp = new Hono<AppEnv>();

mountCrudResource(ownApp, {
  basePath: "/watches",
  listKey: "watches",
  itemKey: "watch",
  noun: "watch entry",
  nounTitle: "Watch entry",
  feature: "own",
  table: "own_watches",
  pkColumn: "watch_id",
  idPrefix: "own",
  selectSql: SELECT,
  tableAlias: "w",
  orderBy: "w.holder_name COLLATE NOCASE",
  toJson: (r: WatchRow): OwnWatch => ({
    watchId: r.watch_id,
    holderName: r.holder_name,
    cik: r.cik,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  }),
  createSchema,
  insertColumns: ["holder_name", "cik", "note"],
  toInsertValues: (body, { id }) => {
    const cik = body.cik ?? null;
    const note = body.note ?? null;
    return {
      values: [body.holderName, cik, note],
      auditAfter: { watchId: id, holderName: body.holderName, cik, note },
    };
  },
  createConflictMessage: (body) => `"${body.holderName}" is already on the watch list.`,
});
