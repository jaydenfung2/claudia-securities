import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource } from "../../../worker/db/crud";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import { RISK_LIMIT_METRICS, RISK_LIMIT_METRIC_ORDER, type RiskLimit, type RiskLimitMetric, type RiskLimitSeverity } from "./types";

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

const metricSchema = z.enum(RISK_LIMIT_METRIC_ORDER as unknown as [RiskLimitMetric, ...RiskLimitMetric[]]);
const severitySchema = z.enum(["warn", "breach"]);

function validateThreshold(metric: RiskLimitMetric, threshold: number, ctx: z.RefinementCtx) {
  const meta = RISK_LIMIT_METRICS[metric];
  if (!Number.isFinite(threshold) || threshold < -100 || threshold > 10_000) {
    ctx.addIssue({ code: "custom", path: ["threshold"], message: "Threshold must be between -100 and 10,000." });
    return;
  }
  if (!meta.allowNegative && threshold < 0) {
    ctx.addIssue({ code: "custom", path: ["threshold"], message: `${meta.label} threshold cannot be negative.` });
    return;
  }
  if (!meta.allowZero && !meta.allowNegative && threshold <= 0) {
    ctx.addIssue({ code: "custom", path: ["threshold"], message: `${meta.label} threshold must be above zero.` });
  }
}

const createSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100),
    metric: metricSchema,
    threshold: z.number().finite(),
    severity: severitySchema.default("warn"),
    active: z.boolean().default(true),
    note: z.string().trim().max(500).nullish(),
  })
  .superRefine((body, ctx) => validateThreshold(body.metric, body.threshold, ctx));

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(100).optional(),
    metric: metricSchema.optional(),
    threshold: z.number().finite().optional(),
    severity: severitySchema.optional(),
    active: z.boolean().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.")
  .superRefine((body, ctx) => {
    if (body.metric !== undefined && body.threshold !== undefined) {
      validateThreshold(body.metric, body.threshold, ctx);
    } else if (body.threshold !== undefined && (body.threshold < -100 || body.threshold > 10_000)) {
      ctx.addIssue({ code: "custom", path: ["threshold"], message: "Threshold must be between -100 and 10,000." });
    }
  });

export const riskApp = new Hono<AppEnv>();

mountCrudResource(riskApp, {
  basePath: "/limits",
  listKey: "limits",
  itemKey: "limit",
  noun: "risk limit",
  nounTitle: "Risk limit",
  feature: "risk",
  table: "risk_limits",
  pkColumn: "limit_id",
  idPrefix: "rsk",
  selectSql: SELECT,
  tableAlias: "l",
  orderBy: "l.active DESC, l.severity ASC, l.name COLLATE NOCASE",
  toJson: (r: LimitRow): RiskLimit => ({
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
  }),
  createSchema,
  insertColumns: ["name", "metric", "threshold", "severity", "active", "note"],
  toInsertValues: (body, { id }) => {
    const note = body.note || null;
    return {
      values: [body.name, body.metric, body.threshold, body.severity, body.active ? 1 : 0, note],
      auditAfter: { limitId: id, name: body.name, metric: body.metric, threshold: body.threshold, severity: body.severity, active: body.active, note },
    };
  },
  createConflictMessage: (body) => `A risk limit named "${body.name}" already exists.`,
  patch: {
    schema: patchSchema,
    validate: (before, body) => {
      const effectiveMetric = body.metric ?? before.metric;
      const effectiveThreshold = body.threshold ?? before.threshold;
      const meta = RISK_LIMIT_METRICS[effectiveMetric];
      if (!Number.isFinite(effectiveThreshold) || effectiveThreshold < -100 || effectiveThreshold > 10_000) {
        throw new ApiError("bad_request", "Threshold must be between -100 and 10,000.");
      }
      if (!meta.allowNegative && effectiveThreshold < 0) {
        throw new ApiError("bad_request", `${meta.label} threshold cannot be negative.`);
      }
      if (!meta.allowZero && !meta.allowNegative && effectiveThreshold <= 0) {
        throw new ApiError("bad_request", `${meta.label} threshold must be above zero.`);
      }
    },
    toSet: (body) => {
      const set: Record<string, string | number | null> = {};
      if (body.name !== undefined) set["name"] = body.name;
      if (body.metric !== undefined) set["metric"] = body.metric;
      if (body.threshold !== undefined) set["threshold"] = body.threshold;
      if (body.severity !== undefined) set["severity"] = body.severity;
      if (body.active !== undefined) set["active"] = body.active ? 1 : 0;
      if (body.note !== undefined) set["note"] = body.note;
      return set;
    },
    conflictMessage: "A risk limit with that name already exists.",
  },
});
