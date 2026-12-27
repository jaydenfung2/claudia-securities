import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource } from "../../../worker/db/crud";
import type { AppEnv } from "../../../worker/types";
import type { ErnNote, ErnStance } from "./types";

interface NoteRow {
  note_id: string;
  symbol: string;
  fiscal_period: string;
  stance: string;
  note: string;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT n.note_id, n.symbol, n.fiscal_period, n.stance, n.note,
                       n.created_by, u.initials, n.created_at, n.version
                  FROM ern_notes n
                  LEFT JOIN users u ON u.user_id = n.created_by`;

const stanceSchema = z.enum(["bullish", "neutral", "bearish", "watch"]);

const createSchema = z.strictObject({
  symbol: z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()),
  fiscalPeriod: z.string().trim().min(1).max(40),
  stance: stanceSchema,
  note: z.string().trim().min(1).max(2000),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    symbol: z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()).optional(),
    fiscalPeriod: z.string().trim().min(1).max(40).optional(),
    stance: stanceSchema.optional(),
    note: z.string().trim().min(1).max(2000).optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const ernApp = new Hono<AppEnv>();

mountCrudResource(ernApp, {
  basePath: "/notes",
  listKey: "notes",
  itemKey: "note",
  noun: "earnings note",
  nounTitle: "Note",
  feature: "ern",
  table: "ern_notes",
  pkColumn: "note_id",
  idPrefix: "ern",
  selectSql: SELECT,
  tableAlias: "n",
  orderBy: "n.created_at DESC",
  listFilter: (c) => {
    const symbol = c.req.query("symbol")?.trim().toUpperCase();
    return symbol ? { whereSql: "n.symbol = ?", binds: [symbol] } : {};
  },
  toJson: (r: NoteRow): ErnNote => ({
    noteId: r.note_id,
    symbol: r.symbol,
    fiscalPeriod: r.fiscal_period,
    stance: r.stance as ErnStance,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  }),
  createSchema,
  insertColumns: ["symbol", "fiscal_period", "stance", "note"],
  toInsertValues: (body, { id }) => ({
    values: [body.symbol, body.fiscalPeriod, body.stance, body.note],
    auditAfter: { noteId: id, ...body },
  }),
  patch: {
    schema: patchSchema,
    toSet: (body) => {
      const set: Record<string, string | number | null> = {};
      if (body.symbol !== undefined) set["symbol"] = body.symbol;
      if (body.fiscalPeriod !== undefined) set["fiscal_period"] = body.fiscalPeriod;
      if (body.stance !== undefined) set["stance"] = body.stance;
      if (body.note !== undefined) set["note"] = body.note;
      return set;
    },
  },
});
