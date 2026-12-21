import { Hono } from "hono";
import { z } from "zod";
import { newId, parseBody } from "../../../core/api/http";
import { requireRole } from "../../../worker/auth/middleware";
import { versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError, conflictError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import { outcomes, type MeetingItem } from "./types";

const suggestion = z.strictObject({
  date: z.iso.date(),
  symbol: z.string().trim().regex(/^[a-zA-Z0-9._:/-]{1,24}$/).toUpperCase().nullable().default(null),
  title: z.string().trim().min(1).max(180),
  note: z.string().trim().max(4000).default(""),
});
const outcome = z.strictObject({
  version: z.number().int().positive(),
  status: z.enum(outcomes),
  decision: z.string().trim().min(1).max(4000),
});

const select = `SELECT m.id, m.meeting_date AS date, m.symbol, m.title, m.note,
  m.status, COALESCE(a.initials, m.created_by) AS createdBy, m.decision,
  COALESCE(p.initials, m.decided_by) AS decidedBy, m.version
  FROM meet_items m LEFT JOIN users a ON a.user_id = m.created_by
  LEFT JOIN users p ON p.user_id = m.decided_by`;

async function findItem(db: D1Database, id: string) {
  const row = await db.prepare(select + " WHERE m.id = ?").bind(id).first<MeetingItem>();
  if (!row) throw new ApiError("not_found", "Agenda item not found.");
  return row;
}

export const meetApp = new Hono<AppEnv>();

meetApp.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(select + " ORDER BY m.meeting_date DESC, m.created_at, m.id").all<MeetingItem>();
  return c.json({ items: results });
});

meetApp.post("/", requireRole("trade"), async (c) => {
  const body = await parseBody(c.req.raw, suggestion);
  const db = c.env.DB;
  const id = newId("meet");
  const userId = c.var.user.userId;
  await writeWithAudit(db, {
    statements: [db.prepare(
      "INSERT INTO meet_items (id, meeting_date, symbol, title, note, created_by) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(id, body.date, body.symbol, body.title, body.note, userId)],
    audit: {
      userId, feature: "meet", action: "suggest", tableName: "meet_items", recordId: id,
      requestId: c.var.requestId, after: { ...body, status: "suggested" },
    },
  });
  return c.json({ item: await findItem(db, id) }, 201);
});

meetApp.patch("/:id", requireRole("pm"), async (c) => {
  const { version, status, decision } = await parseBody(c.req.raw, outcome);
  const db = c.env.DB;
  const id = c.req.param("id");
  const before = await findItem(db, id);
  if (before.version !== version) throw conflictError();
  if (before.status !== "suggested" && before.status !== "deferred") {
    throw new ApiError("conflict", "This agenda item already has a final decision.");
  }
  const userId = c.var.user.userId;
  await versionedUpdate(db, {
    table: "meet_items", pkColumn: "id", id, expectedVersion: version,
    set: { status, decision, decided_by: userId, decided_at: new Date().toISOString() },
  }, {
    userId, feature: "meet", action: "decide", tableName: "meet_items", recordId: id,
    requestId: c.var.requestId, before, after: { status, decision, version: version + 1 },
  });
  return c.json({ item: await findItem(db, id) });
});
