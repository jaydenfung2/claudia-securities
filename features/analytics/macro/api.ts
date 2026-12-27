import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource } from "../../../worker/db/crud";
import type { AppEnv } from "../../../worker/types";

export const MACRO_REGIMES = ["risk_on", "risk_off", "inflation", "recession", "rates", "fx"] as const;
export type MacroRegime = (typeof MACRO_REGIMES)[number];

export interface MacroNote {
  noteId: string;
  regime: MacroRegime;
  title: string;
  body: string;
  createdBy: string;
  createdAt: string;
  version: number;
}

interface NoteRow {
  note_id: string;
  regime: MacroRegime;
  title: string;
  body: string;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT n.note_id, n.regime, n.title, n.body, n.created_by, u.initials, n.created_at, n.version
                  FROM macro_notes n
                  LEFT JOIN users u ON u.user_id = n.created_by`;

const createSchema = z.strictObject({
  regime: z.enum(MACRO_REGIMES).default("rates"),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(2000),
});

export const macroApp = new Hono<AppEnv>();

mountCrudResource(macroApp, {
  basePath: "/notes",
  listKey: "notes",
  itemKey: "note",
  noun: "note",
  feature: "macro",
  table: "macro_notes",
  pkColumn: "note_id",
  idPrefix: "mcr",
  selectSql: SELECT,
  tableAlias: "n",
  orderBy: "n.created_at DESC",
  limit: 100,
  toJson: (r: NoteRow): MacroNote => ({
    noteId: r.note_id,
    regime: r.regime,
    title: r.title,
    body: r.body,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  }),
  createSchema,
  insertColumns: ["regime", "title", "body"],
  toInsertValues: (body, { id }) => ({
    values: [body.regime, body.title, body.body],
    auditAfter: { noteId: id, regime: body.regime, title: body.title },
  }),
});
