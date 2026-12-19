import { Hono } from "hono";
import { z } from "zod";
import { newId, parseBody } from "../../../core/api/http";
import { auditStatement, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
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

function toJson(r: NoteRow): ErnNote {
  return {
    noteId: r.note_id,
    symbol: r.symbol,
    fiscalPeriod: r.fiscal_period,
    stance: r.stance as ErnStance,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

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

// GET /api/ern/notes?symbol=NVDA
ernApp.get("/notes", async (c) => {
  const symbol = c.req.query("symbol")?.trim().toUpperCase();
  const stmt = symbol
    ? c.env.DB.prepare(`${SELECT} WHERE n.symbol = ? ORDER BY n.created_at DESC`).bind(symbol)
    : c.env.DB.prepare(`${SELECT} ORDER BY n.created_at DESC`);
  const { results } = await stmt.all<NoteRow>();
  return c.json({ notes: results.map(toJson) });
});

// POST /api/ern/notes
ernApp.post("/notes", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("ern");
  const now = new Date().toISOString();

  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO ern_notes (note_id, symbol, fiscal_period, stance, note, created_by, created_at, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .bind(id, body.symbol, body.fiscalPeriod, body.stance, body.note, c.var.user.userId, now),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "ern",
      action: "create",
      tableName: "ern_notes",
      recordId: id,
      after: { noteId: id, ...body },
      requestId: c.var.requestId,
    },
  });

  const row = await db.prepare(`${SELECT} WHERE n.note_id = ?`).bind(id).first<NoteRow>();
  if (!row) throw new ApiError("internal", "Note was not saved.");
  return c.json({ note: toJson(row) }, 201);
});

// PATCH /api/ern/notes/:id
ernApp.patch("/notes/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE n.note_id = ?`).bind(id).first<NoteRow>();
  if (!before) throw new ApiError("not_found", "No such earnings note.");

  const set: Record<string, string | number | null> = {};
  if (body.symbol !== undefined) set["symbol"] = body.symbol;
  if (body.fiscalPeriod !== undefined) set["fiscal_period"] = body.fiscalPeriod;
  if (body.stance !== undefined) set["stance"] = body.stance;
  if (body.note !== undefined) set["note"] = body.note;

  await versionedUpdate(
    db,
    { table: "ern_notes", pkColumn: "note_id", id, expectedVersion: body.version, set },
    {
      userId: c.var.user.userId,
      feature: "ern",
      action: "update",
      tableName: "ern_notes",
      recordId: id,
      before: toJson(before),
      after: { ...toJson(before), ...body, version: body.version + 1 },
      requestId: c.var.requestId,
    },
  );

  const after = await db.prepare(`${SELECT} WHERE n.note_id = ?`).bind(id).first<NoteRow>();
  return c.json({ note: after ? toJson(after) : null });
});

// DELETE /api/ern/notes/:id
ernApp.delete("/notes/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE n.note_id = ?`).bind(id).first<NoteRow>();
  if (!before) throw new ApiError("not_found", "No such earnings note.");

  await db.batch([
    db.prepare("DELETE FROM ern_notes WHERE note_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "ern",
      action: "delete",
      tableName: "ern_notes",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
