import { Hono } from "hono";
import { z } from "zod";
import { newId, parseBody } from "../../../core/api/http";
import { auditStatement, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import { ALERT_KINDS, type AlertEvent, type AlertKind, type AlertRule } from "./types";

interface RuleRow {
  rule_id: string;
  symbol: string | null;
  kind: string;
  threshold: number;
  cooldown_mins: number;
  active: number;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

interface EventRow {
  event_id: string;
  rule_id: string | null;
  symbol: string | null;
  message: string;
  triggered_value: number | null;
  triggered_at: string;
  acked: number;
  acked_by: string | null;
  acked_initials: string | null;
  acked_at: string | null;
}

const SELECT_RULE = `SELECT r.rule_id, r.symbol, r.kind, r.threshold, r.cooldown_mins, r.active,
                            r.note, r.created_by, u.initials, r.created_at, r.version
                       FROM alert_rules r
                       LEFT JOIN users u ON u.user_id = r.created_by`;

const SELECT_EVENT = `SELECT e.event_id, e.rule_id, e.symbol, e.message, e.triggered_value,
                             e.triggered_at, e.acked, e.acked_by, u.initials AS acked_initials, e.acked_at
                        FROM alert_events e
                        LEFT JOIN users u ON u.user_id = e.acked_by`;

function toRuleJson(r: RuleRow): AlertRule {
  return {
    ruleId: r.rule_id,
    symbol: r.symbol,
    kind: r.kind as AlertKind,
    threshold: r.threshold,
    cooldownMins: r.cooldown_mins,
    active: r.active === 1,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

function toEventJson(e: EventRow): AlertEvent {
  return {
    eventId: e.event_id,
    ruleId: e.rule_id,
    symbol: e.symbol,
    message: e.message,
    triggeredValue: e.triggered_value,
    triggeredAt: e.triggered_at,
    acked: e.acked === 1,
    ackedBy: e.acked_by ? (e.acked_initials ?? e.acked_by) : null,
    ackedAt: e.acked_at,
  };
}

const optionalSymbol = z
  .string()
  .trim()
  .max(20)
  .transform((s) => (s === "" ? null : s.toUpperCase()))
  .nullish();

const createRuleSchema = z.strictObject({
  symbol: optionalSymbol,
  kind: z.enum(ALERT_KINDS),
  threshold: z.number().finite(),
  cooldownMins: z.number().int().min(0).max(43_200).optional(),
  active: z.boolean().optional(),
  note: z.string().trim().max(500).nullish(),
});

const patchRuleSchema = z
  .strictObject({
    version: z.number().int().min(1),
    symbol: z
      .string()
      .trim()
      .max(20)
      .transform((s) => (s === "" ? null : s.toUpperCase()))
      .nullable()
      .optional(),
    kind: z.enum(ALERT_KINDS).optional(),
    threshold: z.number().finite().optional(),
    cooldownMins: z.number().int().min(0).max(43_200).optional(),
    active: z.boolean().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

const createEventSchema = z.strictObject({
  ruleId: z.string().trim().min(1).max(64).nullish(),
  symbol: optionalSymbol,
  message: z.string().trim().min(1).max(500),
  triggeredValue: z.number().finite().nullish(),
  triggeredAt: z
    .string()
    .trim()
    .refine((s) => Number.isFinite(Date.parse(s)), "Invalid timestamp.")
    .optional(),
});

export const alertApp = new Hono<AppEnv>();

// GET /api/alert/rules
alertApp.get("/rules", async (c) => {
  const symbolParam = c.req.query("symbol")?.trim().toUpperCase();
  const activeParam = c.req.query("active")?.trim().toLowerCase();

  const clauses: string[] = [];
  const binds: (string | number)[] = [];

  if (symbolParam) {
    clauses.push("UPPER(r.symbol) = ?");
    binds.push(symbolParam);
  }
  if (activeParam === "1" || activeParam === "true") {
    clauses.push("r.active = 1");
  } else if (activeParam === "0" || activeParam === "false") {
    clauses.push("r.active = 0");
  }

  const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
  const { results } = await c.env.DB.prepare(`${SELECT_RULE}${where} ORDER BY r.created_at DESC`)
    .bind(...binds)
    .all<RuleRow>();
  return c.json({ rules: results.map(toRuleJson) });
});

// POST /api/alert/rules
alertApp.post("/rules", async (c) => {
  const body = await parseBody(c.req.raw, createRuleSchema);
  const db = c.env.DB;
  const id = newId("alr");
  const now = new Date().toISOString();
  const symbol = body.symbol ?? null;
  const cooldownMins = body.cooldownMins ?? 60;
  const active = body.active === false ? 0 : 1;
  const note = body.note || null;

  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO alert_rules (rule_id, symbol, kind, threshold, cooldown_mins, active, note, created_by, created_at, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .bind(id, symbol, body.kind, body.threshold, cooldownMins, active, note, c.var.user.userId, now),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "alert",
      action: "create",
      tableName: "alert_rules",
      recordId: id,
      after: { ruleId: id, symbol, kind: body.kind, threshold: body.threshold, cooldownMins, active: active === 1, note },
      requestId: c.var.requestId,
    },
  });

  const row = await db.prepare(`${SELECT_RULE} WHERE r.rule_id = ?`).bind(id).first<RuleRow>();
  if (!row) throw new ApiError("internal", "Alert rule was not saved.");
  return c.json({ rule: toRuleJson(row) }, 201);
});

// PATCH /api/alert/rules/:id
alertApp.patch("/rules/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchRuleSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT_RULE} WHERE r.rule_id = ?`).bind(id).first<RuleRow>();
  if (!before) throw new ApiError("not_found", "No such alert rule.");

  const set: Record<string, string | number | null> = {};
  if (body.symbol !== undefined) set["symbol"] = body.symbol;
  if (body.kind !== undefined) set["kind"] = body.kind;
  if (body.threshold !== undefined) set["threshold"] = body.threshold;
  if (body.cooldownMins !== undefined) set["cooldown_mins"] = body.cooldownMins;
  if (body.active !== undefined) set["active"] = body.active ? 1 : 0;
  if (body.note !== undefined) set["note"] = body.note;

  await versionedUpdate(
    db,
    { table: "alert_rules", pkColumn: "rule_id", id, expectedVersion: body.version, set },
    {
      userId: c.var.user.userId,
      feature: "alert",
      action: "update",
      tableName: "alert_rules",
      recordId: id,
      before: toRuleJson(before),
      after: { ...toRuleJson(before), ...body, version: body.version + 1 },
      requestId: c.var.requestId,
    },
  );

  const after = await db.prepare(`${SELECT_RULE} WHERE r.rule_id = ?`).bind(id).first<RuleRow>();
  return c.json({ rule: after ? toRuleJson(after) : null });
});

// DELETE /api/alert/rules/:id
alertApp.delete("/rules/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT_RULE} WHERE r.rule_id = ?`).bind(id).first<RuleRow>();
  if (!before) throw new ApiError("not_found", "No such alert rule.");

  await db.batch([
    db.prepare("DELETE FROM alert_rules WHERE rule_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "alert",
      action: "delete",
      tableName: "alert_rules",
      recordId: id,
      before: toRuleJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});

// GET /api/alert/events
alertApp.get("/events", async (c) => {
  const unacked = c.req.query("unacked")?.trim().toLowerCase();
  const where = unacked === "1" || unacked === "true" ? " WHERE e.acked = 0" : "";
  const { results } = await c.env.DB.prepare(`${SELECT_EVENT}${where} ORDER BY e.triggered_at DESC LIMIT 500`).all<EventRow>();
  return c.json({ events: results.map(toEventJson) });
});

// POST /api/alert/events
alertApp.post("/events", async (c) => {
  const body = await parseBody(c.req.raw, createEventSchema);
  const db = c.env.DB;

  const ruleId = body.ruleId ?? null;
  if (ruleId) {
    const exists = await db.prepare("SELECT rule_id FROM alert_rules WHERE rule_id = ?").bind(ruleId).first<{ rule_id: string }>();
    if (!exists) throw new ApiError("not_found", "No such alert rule.");
  }

  const id = newId("ale");
  const now = body.triggeredAt ?? new Date().toISOString();
  const symbol = body.symbol ?? null;
  const triggeredValue = body.triggeredValue ?? null;

  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO alert_events (event_id, rule_id, symbol, message, triggered_value, triggered_at, acked)
           VALUES (?, ?, ?, ?, ?, ?, 0)`,
        )
        .bind(id, ruleId, symbol, body.message, triggeredValue, now),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "alert",
      action: "trigger",
      tableName: "alert_events",
      recordId: id,
      after: { eventId: id, ruleId, symbol, message: body.message, triggeredValue, triggeredAt: now },
      requestId: c.var.requestId,
    },
  });

  const row = await db.prepare(`${SELECT_EVENT} WHERE e.event_id = ?`).bind(id).first<EventRow>();
  if (!row) throw new ApiError("internal", "Alert event was not saved.");
  return c.json({ event: toEventJson(row) }, 201);
});

// PATCH /api/alert/events/:id/ack
alertApp.patch("/events/:id/ack", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT_EVENT} WHERE e.event_id = ?`).bind(id).first<EventRow>();
  if (!before) throw new ApiError("not_found", "No such alert event.");

  const now = new Date().toISOString();
  await db.batch([
    db
      .prepare("UPDATE alert_events SET acked = 1, acked_by = ?, acked_at = ? WHERE event_id = ?")
      .bind(c.var.user.userId, now, id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "alert",
      action: "ack",
      tableName: "alert_events",
      recordId: id,
      before: toEventJson(before),
      after: { ...toEventJson(before), acked: true, ackedBy: c.var.user.userId, ackedAt: now },
      requestId: c.var.requestId,
    }),
  ]);

  const after = await db.prepare(`${SELECT_EVENT} WHERE e.event_id = ?`).bind(id).first<EventRow>();
  return c.json({ event: after ? toEventJson(after) : null });
});
