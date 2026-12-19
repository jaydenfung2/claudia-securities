import { Hono } from "hono";
import { z } from "zod";
import { isUniqueViolation, newId, parseBody } from "../../../core/api/http";
import { auditStatement, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import type { RiskLimit, RiskLimitMetric, RiskLimitSeverity } from "./types";

interface LimitRow {
  limit_id: string;
  name: string;
  metric: RiskLimitMetric;
  threshold: number;
  severity: RiskLimitSeverity;
  active: number;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT l.limit_id, l.name, l.metric, l.threshold, l.severity, l.active,
                       l.note, l.created_by, u.initials, l.created_at, l.version
                  FROM risk_limits l
                  LEFT JOIN users u ON u.user_id = l.created_by`;

function toJson(r: LimitRow): RiskLimit {
  return {
    limitId: r.limit_id,
    name: r.name,
    metric: r.metric,
    threshold: r.threshold,
    severity: r.severity,
    active: r.active === 1,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

const metricSchema = z.enum([
  "max_weight_pct",
  "var_95_pct",
  "max_drawdown_pct",
  "gross_exposure_pct",
  "days_to_liquidate",
]);

const severitySchema = z.enum(["warn", "breach"]);

const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  metric: metricSchema,
  threshold: z.number().finite().positive(),
  severity: severitySchema.default("warn"),
  active: z.boolean().default(true),
  note: z.string().trim().max(500).nullish(),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(100).optional(),
    metric: metricSchema.optional(),
    threshold: z.number().finite().positive().optional(),
    severity: severitySchema.optional(),
    active: z.boolean().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const riskApp = new Hono<AppEnv>();

// GET /api/risk/limits
riskApp.get("/limits", async (c) => {
  const { results } = await c.env.DB.prepare(
    `${SELECT} ORDER BY l.active DESC, l.severity ASC, l.name COLLATE NOCASE`,
  ).all<LimitRow>();
  return c.json({ limits: results.map(toJson) });
});

// POST /api/risk/limits
riskApp.post("/limits", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("rsk");
  const now = new Date().toISOString();
  const note = body.note || null;
  const activeInt = body.active ? 1 : 0;

  try {
    await writeWithAudit(db, {
      statements: [
        db
          .prepare(
            `INSERT INTO risk_limits (limit_id, name, metric, threshold, severity, active, note, created_by, created_at, version)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          )
          .bind(id, body.name, body.metric, body.threshold, body.severity, activeInt, note, c.var.user.userId, now),
      ],
      audit: {
        userId: c.var.user.userId,
        feature: "risk",
        action: "create",
        tableName: "risk_limits",
        recordId: id,
        after: {
          limitId: id,
          name: body.name,
          metric: body.metric,
          threshold: body.threshold,
          severity: body.severity,
          active: body.active,
          note,
        },
        requestId: c.var.requestId,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", `A risk limit named "${body.name}" already exists.`);
    throw e;
  }

  const row = await db.prepare(`${SELECT} WHERE l.limit_id = ?`).bind(id).first<LimitRow>();
  if (!row) throw new ApiError("internal", "Risk limit was not saved.");
  return c.json({ limit: toJson(row) }, 201);
});

// PATCH /api/risk/limits/:id
riskApp.patch("/limits/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE l.limit_id = ?`).bind(id).first<LimitRow>();
  if (!before) throw new ApiError("not_found", "No such risk limit.");

  const set: Record<string, string | number | null> = {};
  if (body.name !== undefined) set["name"] = body.name;
  if (body.metric !== undefined) set["metric"] = body.metric;
  if (body.threshold !== undefined) set["threshold"] = body.threshold;
  if (body.severity !== undefined) set["severity"] = body.severity;
  if (body.active !== undefined) set["active"] = body.active ? 1 : 0;
  if (body.note !== undefined) set["note"] = body.note;

  const beforeJson = toJson(before);
  try {
    await versionedUpdate(
      db,
      { table: "risk_limits", pkColumn: "limit_id", id, expectedVersion: body.version, set },
      {
        userId: c.var.user.userId,
        feature: "risk",
        action: "update",
        tableName: "risk_limits",
        recordId: id,
        before: beforeJson,
        after: { ...beforeJson, ...body, version: body.version + 1 },
        requestId: c.var.requestId,
      },
    );
  } catch (e) {
    if (isUniqueViolation(e)) throw new ApiError("conflict", "A risk limit with that name already exists.");
    throw e;
  }

  const after = await db.prepare(`${SELECT} WHERE l.limit_id = ?`).bind(id).first<LimitRow>();
  return c.json({ limit: after ? toJson(after) : null });
});

// DELETE /api/risk/limits/:id
riskApp.delete("/limits/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE l.limit_id = ?`).bind(id).first<LimitRow>();
  if (!before) throw new ApiError("not_found", "No such risk limit.");

  await db.batch([
    db.prepare("DELETE FROM risk_limits WHERE limit_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "risk",
      action: "delete",
      tableName: "risk_limits",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
