import { ApiError, conflictError } from "../errors";

export interface AuditEntry {
  userId: string;
  feature: string;
  action: string;
  tableName: string;
  recordId: string;
  before?: unknown;
  after?: unknown;
  requestId?: string | null;
}

export function auditStatement(db: D1Database, a: AuditEntry): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO audit_log (at, user_id, feature, action, table_name, record_id, before, after, request_id)
       VALUES (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      a.userId,
      a.feature,
      a.action,
      a.tableName,
      a.recordId,
      a.before === undefined ? null : JSON.stringify(a.before),
      a.after === undefined ? null : JSON.stringify(a.after),
      a.requestId ?? null,
    );
}

/** Runs the statements plus the audit row in ONE D1 batch (transactional). */
export async function writeWithAudit(
  db: D1Database,
  args: { statements: D1PreparedStatement[]; audit: AuditEntry },
): Promise<D1Result[]> {
  return db.batch([...args.statements, auditStatement(db, args.audit)]);
}

export interface VersionedUpdate {
  table: string;
  pkColumn: string;
  id: string | number;
  expectedVersion: number;
  /** column -> new value. Must not contain `version`. */
  set: Record<string, string | number | null>;
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Builds `UPDATE t SET ..., version = version + 1 WHERE pk = ? AND version = ?`.
 * Identifiers are validated; values are always bound.
 */
export function versionedUpdateStatement(db: D1Database, u: VersionedUpdate): D1PreparedStatement {
  const cols = Object.keys(u.set);
  if (cols.length === 0) throw new ApiError("bad_request", "Nothing to update.");
  for (const name of [u.table, u.pkColumn, ...cols]) {
    if (!IDENT.test(name)) throw new Error(`Invalid SQL identifier: ${name}`);
  }
  if (cols.includes("version")) throw new Error("version is managed by versionedUpdate");
  const assignments = cols.map((c) => `${c} = ?`).join(", ");
  return db
    .prepare(
      `UPDATE ${u.table} SET ${assignments}, version = version + 1 WHERE ${u.pkColumn} = ? AND version = ?`,
    )
    .bind(...cols.map((c) => u.set[c] as string | number | null), u.id, u.expectedVersion);
}

/**
 * Versioned update with audit in one batch. If the version did not match,
 * no row changed: throws a 409 conflict. The audit row is then rolled back too:
 * we guard it with a changes() check so a conflicting write is never audited.
 */
export async function versionedUpdate(
  db: D1Database,
  u: VersionedUpdate,
  audit: AuditEntry,
): Promise<void> {
  const update = versionedUpdateStatement(db, u);
  const guardedAudit = db
    .prepare(
      `INSERT INTO audit_log (at, user_id, feature, action, table_name, record_id, before, after, request_id)
       SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?, ?, ?, ?, ?, ?, ?, ?
       WHERE changes() > 0`,
    )
    .bind(
      audit.userId,
      audit.feature,
      audit.action,
      audit.tableName,
      audit.recordId,
      audit.before === undefined ? null : JSON.stringify(audit.before),
      audit.after === undefined ? null : JSON.stringify(audit.after),
      audit.requestId ?? null,
    );
  const [result] = await db.batch([update, guardedAudit]);
  if (!result || (result.meta.changes ?? 0) === 0) throw conflictError();
}

/** Rejects request bodies that try to set created_by / createdBy (at any depth). */
export function rejectCreatedBy(body: unknown): void {
  const seen = new Set<unknown>();
  const walk = (v: unknown): boolean => {
    if (v === null || typeof v !== "object" || seen.has(v)) return false;
    seen.add(v);
    if (Array.isArray(v)) return v.some(walk);
    for (const [k, val] of Object.entries(v)) {
      if (k.toLowerCase() === "created_by" || k === "createdBy" || walk(val)) return true;
    }
    return false;
  };
  if (walk(body)) {
    throw new ApiError("bad_request", "created_by is set by the server and cannot be sent.");
  }
}
