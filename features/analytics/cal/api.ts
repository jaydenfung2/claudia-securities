import { Hono } from "hono";
import { z } from "zod";
import { newId, parseBody } from "../../../core/api/http";
import { isIsoDate } from "../../../core/api/trades";
import { auditStatement, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import {
  CALENDAR_CATEGORIES,
  CALENDAR_IMPACTS,
  type CalendarCategory,
  type CalendarImpact,
  type CustomCalEvent,
} from "./types";

interface CalEventRow {
  event_id: string;
  title: string;
  event_date: string;
  time_uk: string | null;
  category: CalendarCategory;
  impact: CalendarImpact;
  symbol: string | null;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT e.event_id, e.title, e.event_date, e.time_uk, e.category, e.impact,
                       e.symbol, e.note, e.created_by, u.initials, e.created_at, e.version
                  FROM cal_events e
                  LEFT JOIN users u ON u.user_id = e.created_by`;

function toJson(r: CalEventRow): CustomCalEvent {
  return {
    eventId: r.event_id,
    title: r.title,
    eventDate: r.event_date,
    timeUk: r.time_uk,
    category: r.category,
    impact: r.impact,
    symbol: r.symbol,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

const isoDateField = z.string().trim().refine(isIsoDate, "Use a real date as YYYY-MM-DD.");

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s === "" ? null : s))
    .nullish();

const symbolField = z
  .string()
  .trim()
  .max(20)
  .transform((s) => (s === "" ? null : s.toUpperCase()))
  .nullish();

const createSchema = z.strictObject({
  title: z.string().trim().min(1).max(160),
  eventDate: isoDateField,
  timeUk: optionalText(30),
  category: z.enum(CALENDAR_CATEGORIES).default("custom"),
  impact: z.enum(CALENDAR_IMPACTS).default("medium"),
  symbol: symbolField,
  note: optionalText(500),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    title: z.string().trim().min(1).max(160).optional(),
    eventDate: isoDateField.optional(),
    timeUk: optionalText(30),
    category: z.enum(CALENDAR_CATEGORIES).optional(),
    impact: z.enum(CALENDAR_IMPACTS).optional(),
    symbol: symbolField,
    note: optionalText(500),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const calApp = new Hono<AppEnv>();

// GET /api/cal/events?from=&to=&symbol=
calApp.get("/events", async (c) => {
  const from = (c.req.query("from") ?? "").trim();
  const to = (c.req.query("to") ?? "").trim();
  const symbol = (c.req.query("symbol") ?? "").trim().toUpperCase();

  const clauses: string[] = [];
  const binds: string[] = [];

  if (from) {
    if (!isIsoDate(from)) throw new ApiError("bad_request", "from must be a real date as YYYY-MM-DD.");
    clauses.push("e.event_date >= ?");
    binds.push(from);
  }
  if (to) {
    if (!isIsoDate(to)) throw new ApiError("bad_request", "to must be a real date as YYYY-MM-DD.");
    clauses.push("e.event_date <= ?");
    binds.push(to);
  }
  if (symbol) {
    clauses.push("e.symbol = ?");
    binds.push(symbol);
  }

  const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
  const stmt = c.env.DB.prepare(`${SELECT}${where} ORDER BY e.event_date ASC, e.time_uk ASC, e.title COLLATE NOCASE`).bind(...binds);
  const { results } = await stmt.all<CalEventRow>();
  return c.json({ events: results.map(toJson) });
});

// POST /api/cal/events
calApp.post("/events", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("cal");
  const now = new Date().toISOString();
  const timeUk = body.timeUk ?? null;
  const symbol = body.symbol ?? null;
  const note = body.note ?? null;

  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO cal_events (event_id, title, event_date, time_uk, category, impact, symbol, note, created_by, created_at, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .bind(id, body.title, body.eventDate, timeUk, body.category, body.impact, symbol, note, c.var.user.userId, now),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "cal",
      action: "create",
      tableName: "cal_events",
      recordId: id,
      after: {
        eventId: id,
        title: body.title,
        eventDate: body.eventDate,
        timeUk,
        category: body.category,
        impact: body.impact,
        symbol,
        note,
      },
      requestId: c.var.requestId,
    },
  });

  const row = await db.prepare(`${SELECT} WHERE e.event_id = ?`).bind(id).first<CalEventRow>();
  if (!row) throw new ApiError("internal", "Event was not saved.");
  return c.json({ event: toJson(row) }, 201);
});

// PATCH /api/cal/events/:id
calApp.patch("/events/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE e.event_id = ?`).bind(id).first<CalEventRow>();
  if (!before) throw new ApiError("not_found", "No such calendar event.");

  const set: Record<string, string | number | null> = {};
  if (body.title !== undefined) set["title"] = body.title;
  if (body.eventDate !== undefined) set["event_date"] = body.eventDate;
  if (body.timeUk !== undefined) set["time_uk"] = body.timeUk ?? null;
  if (body.category !== undefined) set["category"] = body.category;
  if (body.impact !== undefined) set["impact"] = body.impact;
  if (body.symbol !== undefined) set["symbol"] = body.symbol ?? null;
  if (body.note !== undefined) set["note"] = body.note ?? null;

  await versionedUpdate(
    db,
    { table: "cal_events", pkColumn: "event_id", id, expectedVersion: body.version, set },
    {
      userId: c.var.user.userId,
      feature: "cal",
      action: "update",
      tableName: "cal_events",
      recordId: id,
      before: toJson(before),
      after: { ...toJson(before), ...body, version: body.version + 1 },
      requestId: c.var.requestId,
    },
  );

  const after = await db.prepare(`${SELECT} WHERE e.event_id = ?`).bind(id).first<CalEventRow>();
  return c.json({ event: after ? toJson(after) : null });
});

// DELETE /api/cal/events/:id
calApp.delete("/events/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE e.event_id = ?`).bind(id).first<CalEventRow>();
  if (!before) throw new ApiError("not_found", "No such calendar event.");

  await db.batch([
    db.prepare("DELETE FROM cal_events WHERE event_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "cal",
      action: "delete",
      tableName: "cal_events",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);

  return c.body(null, 204);
});
