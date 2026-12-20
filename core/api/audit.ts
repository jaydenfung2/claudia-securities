import { Hono } from "hono";
import type { AppEnv } from "../../worker/types";

export interface AuditEntry {
  auditId: number;
  at: string;
  userId: string;
  userInitials: string;
  feature: string;
  action: string;
  tableName: string;
  recordId: string;
  before: string | null;
  after: string | null;
  requestId: string | null;
}

interface AuditRow {
  audit_id: number;
  at: string;
  user_id: string;
  initials: string | null;
  feature: string;
  action: string;
  table_name: string;
  record_id: string;
  before: string | null;
  after: string | null;
  request_id: string | null;
}

export const auditApp = new Hono<AppEnv>();

/** Read-only query over the append-only audit_log table. */
auditApp.get("/", async (c) => {
  const user = c.req.query("user")?.trim();
  const table = c.req.query("table")?.trim();
  const action = c.req.query("action")?.trim();
  const feature = c.req.query("feature")?.trim();
  const from = c.req.query("from")?.trim();
  const to = c.req.query("to")?.trim();
  const rawLimit = Number(c.req.query("limit") ?? 200);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, Math.floor(rawLimit))) : 200;

  const where: string[] = [];
  const binds: (string | number)[] = [];

  if (user) {
    where.push("(a.user_id = ? OR UPPER(COALESCE(u.initials, '')) = UPPER(?))");
    binds.push(user, user);
  }
  if (table) {
    where.push("a.table_name = ?");
    binds.push(table);
  }
  if (action) {
    where.push("a.action = ?");
    binds.push(action);
  }
  if (feature) {
    where.push("a.feature = ?");
    binds.push(feature);
  }
  if (from && /^\d{4}-\d{2}-\d{2}/.test(from)) {
    where.push("a.at >= ?");
    binds.push(from);
  }
  if (to && /^\d{4}-\d{2}-\d{2}/.test(to)) {
    where.push("a.at <= ?");
    binds.push(to.length === 10 ? `${to}T23:59:59.999Z` : to);
  }

  const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const sql = `
    SELECT a.audit_id, a.at, a.user_id, u.initials, a.feature, a.action,
           a.table_name, a.record_id, a.before, a.after, a.request_id
    FROM audit_log a
    LEFT JOIN users u ON u.user_id = a.user_id
    ${clause}
    ORDER BY a.audit_id DESC
    LIMIT ?
  `;
  const result = await c.env.DB.prepare(sql)
    .bind(...binds, limit)
    .all<AuditRow>();

  const entries: AuditEntry[] = (result.results ?? []).map((r) => ({
    auditId: r.audit_id,
    at: r.at,
    userId: r.user_id,
    userInitials: r.initials ?? r.user_id,
    feature: r.feature,
    action: r.action,
    tableName: r.table_name,
    recordId: r.record_id,
    before: r.before,
    after: r.after,
    requestId: r.request_id,
  }));

  return c.json({ entries });
});
