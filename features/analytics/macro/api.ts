import { Hono } from "hono";
import { z } from "zod";
import { newId, parseBody } from "../../../core/api/http";
import { auditStatement, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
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

const toJson = (r: NoteRow): MacroNote => ({
  noteId: r.note_id,
  regime: r.regime,
  title: r.title,
  body: r.body,
  createdBy: r.initials ?? r.created_by,
  createdAt: r.created_at,
  version: r.version,
});

const createSchema = z.strictObject({
  regime: z.enum(MACRO_REGIMES).default("rates"),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(2000),
});

export const macroApp = new Hono<AppEnv>();

// GET /api/macro/notes
macroApp.get("/notes", async (c) => {
  const { results } = await c.env.DB.prepare(`${SELECT} ORDER BY n.created_at DESC LIMIT 100`).all<NoteRow>();
  return c.json({ notes: results.map(toJson) });
});

// POST /api/macro/notes
macroApp.post("/notes", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("mcr");
  const now = new Date().toISOString();
  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO macro_notes (note_id, regime, title, body, created_by, created_at, version)
           VALUES (?, ?, ?, ?, ?, ?, 1)`,
        )
        .bind(id, body.regime, body.title, body.body, c.var.user.userId, now),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "macro",
      action: "create",
      tableName: "macro_notes",
      recordId: id,
      after: { noteId: id, regime: body.regime, title: body.title },
      requestId: c.var.requestId,
    },
  });
  const row = await db.prepare(`${SELECT} WHERE n.note_id = ?`).bind(id).first<NoteRow>();
  if (!row) throw new ApiError("internal", "Note was not saved.");
  return c.json({ note: toJson(row) }, 201);
});

// DELETE /api/macro/notes/:id
macroApp.delete("/notes/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE n.note_id = ?`).bind(id).first<NoteRow>();
  if (!before) throw new ApiError("not_found", "No such note.");
  await db.batch([
    db.prepare("DELETE FROM macro_notes WHERE note_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "macro",
      action: "delete",
      tableName: "macro_notes",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
