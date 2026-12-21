import { Hono } from "hono";
import { z } from "zod";
import { newId, parseBody } from "../../../core/api/http";
import { requireRole } from "../../../worker/auth/middleware";
import { versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError, conflictError } from "../../../worker/errors";
import { ROLE_ORDER, type AppEnv } from "../../../worker/types";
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
  COALESCE(p.initials, m.decided_by) AS decidedBy, m.version, m.created_by AS creatorId,
  m.ic_result AS icResult, m.ic_note AS icNote, m.ic_at AS icAt, COALESCE(u.initials, m.ic_by) AS icBy
  FROM meet_items m LEFT JOIN users a ON a.user_id = m.created_by
  LEFT JOIN users p ON p.user_id = m.decided_by
  LEFT JOIN users u ON u.user_id = m.ic_by WHERE m.archived_at IS NULL`;

async function findItem(db: D1Database, id: string) {
  const row = await db.prepare(select + " AND m.id = ?").bind(id).first<MeetingItem & { creatorId: string }>();
  if (!row) throw new ApiError("not_found", "Agenda item not found.");
  return row;
}

export const meetApp = new Hono<AppEnv>();

meetApp.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(select + " ORDER BY m.meeting_date DESC, m.created_at, m.id").all<MeetingItem & { creatorId: string }>();
  return c.json({ items: results.map(({ creatorId, ...item }) => ({ ...item, own: creatorId === c.var.user.userId })) });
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
  const { creatorId, ...item } = await findItem(db, id);
  return c.json({ item: { ...item, own: creatorId === userId } }, 201);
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
  const { creatorId, ...item } = await findItem(db, id);
  return c.json({ item: { ...item, own: creatorId === userId } });
});

const revision = z.number().int().positive();
const edit = suggestion.extend({ version: revision });
const close = z.strictObject({
  version: revision,
  result: z.enum(["resolved", "cancelled"]),
  note: z.string().trim().min(1).max(4000),
});

meetApp.patch("/:id/details", requireRole("trade"), async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const before = await findItem(db, id);
  const userId = c.var.user.userId;
  if (ROLE_ORDER[c.var.user.role] < ROLE_ORDER.pm && (before.creatorId !== userId || before.status !== "suggested")) {
    throw new ApiError("forbidden", "Only PMs can edit another analyst's topic or a reviewed item.");
  }
  const { version, date, symbol, title, note } = await parseBody(c.req.raw, edit);
  await versionedUpdate(db, {
    table: "meet_items", pkColumn: "id", id, expectedVersion: version,
    set: { meeting_date: date, symbol, title, note },
  }, {
    userId, feature: "meet", action: "edit", tableName: "meet_items", recordId: id,
    requestId: c.var.requestId, before, after: { date, symbol, title, note, version: version + 1 },
  });
  return c.json({ ok: true });
});

meetApp.patch("/:id/close", requireRole("pm"), async (c) => {
  const db = c.env.DB;
  const id = c.req.param("id");
  const before = await findItem(db, id);
  if (before.status !== "escalated" || before.icResult) throw conflictError();
  const { version, result, note } = await parseBody(c.req.raw, close);
  const userId = c.var.user.userId;
  await versionedUpdate(db, {
    table: "meet_items", pkColumn: "id", id, expectedVersion: version,
    set: { ic_result: result, ic_note: note, ic_by: userId, ic_at: new Date().toISOString() },
  }, {
    userId, feature: "meet", action: "ic_" + result, tableName: "meet_items", recordId: id,
    requestId: c.var.requestId, before, after: { result, note, version: version + 1 },
  });
  return c.json({ ok: true });
});

const archive = z.strictObject({
  date: z.iso.date(),
  scope: z.enum(["item", "agenda"]),
  items: z.array(z.strictObject({ id: z.string().min(1), version: revision })).min(1),
});

meetApp.post("/archive", requireRole("admin"), async (c) => {
  const { date, scope, items } = await parseBody(c.req.raw, archive);
  if (new Set(items.map(item => item.id)).size !== items.length || (scope === "item" && items.length !== 1)) {
    throw new ApiError("bad_request", "Invalid item selection.");
  }
  const db = c.env.DB;
  const at = new Date().toISOString();
  const snapshot = JSON.stringify(items);
  // The selection and all versions must still match at write time, including newly added topics.
  const update = db.prepare(`UPDATE meet_items SET archived_at = ?, version = version + 1 WHERE id IN (
    WITH chosen AS (
    SELECT json_extract(value, '$.id') id, json_extract(value, '$.version') version FROM json_each(?)
  ), matched AS MATERIALIZED (
    SELECT m.id FROM meet_items m JOIN chosen USING (id, version)
    WHERE m.meeting_date = ? AND m.archived_at IS NULL
  )
  SELECT id FROM matched WHERE (SELECT count(*) FROM matched) = ?
    AND (? = 'item' OR (SELECT count(*) FROM meet_items WHERE meeting_date = ? AND archived_at IS NULL) = ?))`)
    .bind(at, snapshot, date, items.length, scope, date, items.length);
  const audit = db.prepare(`INSERT INTO audit_log (at, user_id, feature, action, table_name, record_id, before, after, request_id)
    SELECT ?, ?, 'meet', ?, 'meet_items', ?, ?, ?, ? WHERE changes() > 0`)
    .bind(at, c.var.user.userId, "archive_" + scope, scope === "item" ? items[0]!.id : date,
      snapshot, JSON.stringify({ archivedAt: at }), c.var.requestId ?? null);
  const [result] = await db.batch([update, audit]);
  if (!result || result.meta.changes !== items.length) throw conflictError();
  return c.json({ ok: true });
});
