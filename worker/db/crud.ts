import type { Hono } from "hono";
import type { z } from "zod";
import { isUniqueViolation, newId, parseBody } from "../../core/api/http";
import { auditStatement, versionedUpdate, writeWithAudit } from "./audit";
import { ApiError } from "../errors";
import type { AppEnv } from "../types";

/** Safely parses a JSON text column, returning `fallback` on invalid JSON or type mismatch. */
export function safeJsonParse<T>(
  raw: string,
  fallback: T,
  guard?: (parsed: unknown) => parsed is T,
): T {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (guard) return guard(parsed) ? parsed : fallback;
    return parsed as T;
  } catch {
    return fallback;
  }
}

export interface CrudResourceConfig<
  TRow,
  TDto,
  TCreate extends Record<string, unknown>,
  TPatch extends { version: number } = { version: number },
> {
  /** URL segment mounted on `app`, e.g. `"/benchmarks"`. */
  basePath: string;
  /** Response JSON key for the list route, e.g. `"benchmarks"`. */
  listKey: string;
  /** Response JSON key for single-item routes, e.g. `"benchmark"`. */
  itemKey: string;
  /** Human-readable entity noun for error messages, e.g. `"benchmark"`. */
  noun: string;
  /** Capitalized noun prefix for save errors, e.g. `"Benchmark"`. */
  nounTitle?: string;
  /** Feature key written to `audit_log.feature`. */
  feature: string;
  /** D1 table name. */
  table: string;
  /** Primary key column name. */
  pkColumn: string;
  /** ID prefix passed to `newId(...)`. */
  idPrefix: string;
  /** SELECT query (without WHERE/ORDER BY) with alias `alias` matching `table`. */
  selectSql: string;
  /** Optional SQL table alias used in `WHERE <alias>.<pkColumn> = ?`. Defaults to none. */
  tableAlias?: string;
  /** ORDER BY clause for GET list, e.g. `"b.name COLLATE NOCASE"`. */
  orderBy: string;
  /** Optional LIMIT clause for GET list. */
  limit?: number;
  /** Optional query param filter (e.g. `ticker`) or visibility predicate. */
  listFilter?: (c: {
    req: { query: (name: string) => string | undefined };
    var: { user: { userId: string } };
  }) => {
    whereSql?: string;
    binds?: (string | number)[];
  };
  /** Optional authorization guard run on PATCH/DELETE before mutating. Throw ApiError to deny. */
  authorizeMutation?: (row: TRow, userId: string, action: "update" | "delete") => void;
  /** Row-to-DTO mapper. */
  toJson: (row: TRow) => TDto;
  /** Zod schema for POST body. */
  createSchema: z.ZodType<TCreate>;
  /** Columns to INSERT (excluding `pkColumn`, `created_by`, `created_at`, `version`). */
  insertColumns: readonly string[];
  /** Builds values aligned with `insertColumns` plus optional `auditAfter` payload. */
  toInsertValues: (
    body: TCreate,
    ctx: { id: string; now: string; userId: string },
  ) => { values: (string | number | null)[]; auditAfter?: unknown };
  /** Optional duplicate conflict message on POST unique violation. */
  createConflictMessage?: (body: TCreate) => string;
  /** Optional PATCH route schema & column mapping. */
  patch?: {
    schema: z.ZodType<TPatch>;
    /** Optional cross-field validation against existing row before updating. */
    validate?: (before: TDto, body: TPatch) => void;
    toSet: (body: TPatch) => Record<string, string | number | null>;
    /** Optional custom audit `after` payload; defaults to `{ ...beforeJson, ...body, version: body.version + 1 }`. */
    auditAfter?: (before: TDto, body: TPatch, set: Record<string, string | number | null>) => unknown;
    conflictMessage?: string;
  };
}

/**
 * Mounts standard D1 CRUD routes (`GET`, `POST`, optional `PATCH /:id`, `DELETE /:id`)
 * with optimistic locking (`version`), single-batch `audit_log` writes, and consistent error codes.
 */
export function mountCrudResource<
  TRow,
  TDto,
  TCreate extends Record<string, unknown>,
  TPatch extends { version: number } = { version: number },
>(app: Hono<AppEnv>, cfg: CrudResourceConfig<TRow, TDto, TCreate, TPatch>): void {
  const qualifiedPk = cfg.tableAlias ? `${cfg.tableAlias}.${cfg.pkColumn}` : cfg.pkColumn;
  const nounTitle = cfg.nounTitle ?? `${cfg.noun[0]?.toUpperCase() ?? ""}${cfg.noun.slice(1)}`;
  const limitSql = cfg.limit ? ` LIMIT ${cfg.limit}` : "";

  const cols = [cfg.pkColumn, ...cfg.insertColumns, "created_by", "created_at", "version"];
  const placeholders = [...Array(cols.length - 1).fill("?"), "1"].join(", ");
  const insertSql = `INSERT INTO ${cfg.table} (${cols.join(", ")}) VALUES (${placeholders})`;
  const deleteSql = `DELETE FROM ${cfg.table} WHERE ${cfg.pkColumn} = ?`;
  const selectOneSql = `${cfg.selectSql} WHERE ${qualifiedPk} = ?`;

  app.get(cfg.basePath, async (c) => {
    const filter = cfg.listFilter?.(c);
    const whereSql = filter?.whereSql ? ` WHERE ${filter.whereSql}` : "";
    const sql = `${cfg.selectSql}${whereSql} ORDER BY ${cfg.orderBy}${limitSql}`;
    const baseStmt = c.env.DB.prepare(sql);
    const stmt = filter?.binds?.length ? baseStmt.bind(...filter.binds) : baseStmt;
    const { results } = await stmt.all<TRow>();
    return c.json({ [cfg.listKey]: results.map(cfg.toJson) });
  });

  app.post(cfg.basePath, async (c) => {
    const body = await parseBody(c.req.raw, cfg.createSchema);
    const db = c.env.DB;
    const id = newId(cfg.idPrefix);
    const now = new Date().toISOString();
    const { values, auditAfter } = cfg.toInsertValues(body, { id, now, userId: c.var.user.userId });

    try {
      await writeWithAudit(db, {
        statements: [db.prepare(insertSql).bind(id, ...values, c.var.user.userId, now)],
        audit: {
          userId: c.var.user.userId,
          feature: cfg.feature,
          action: "create",
          tableName: cfg.table,
          recordId: id,
          after: auditAfter ?? { [cfg.pkColumn]: id, ...body },
          requestId: c.var.requestId,
        },
      });
    } catch (e) {
      if (isUniqueViolation(e) && cfg.createConflictMessage) {
        throw new ApiError("conflict", cfg.createConflictMessage(body));
      }
      throw e;
    }

    const row = await db.prepare(selectOneSql).bind(id).first<TRow>();
    if (!row) throw new ApiError("internal", `${nounTitle} was not saved.`);
    return c.json({ [cfg.itemKey]: cfg.toJson(row) }, 201);
  });

  if (cfg.patch) {
    const patchCfg = cfg.patch;
    app.patch(`${cfg.basePath}/:id`, async (c) => {
      const id = c.req.param("id");
      const body = await parseBody(c.req.raw, patchCfg.schema);
      const db = c.env.DB;
      const before = await db.prepare(selectOneSql).bind(id).first<TRow>();
      if (!before) throw new ApiError("not_found", `No such ${cfg.noun}.`);
      cfg.authorizeMutation?.(before, c.var.user.userId, "update");
      const beforeJson = cfg.toJson(before);
      patchCfg.validate?.(beforeJson, body);
      const set = patchCfg.toSet(body);

      try {
        await versionedUpdate(
          db,
          {
            table: cfg.table,
            pkColumn: cfg.pkColumn,
            id,
            expectedVersion: body.version,
            set,
          },
          {
            userId: c.var.user.userId,
            feature: cfg.feature,
            action: "update",
            tableName: cfg.table,
            recordId: id,
            before: beforeJson,
            after: patchCfg.auditAfter
              ? patchCfg.auditAfter(beforeJson, body, set)
              : { ...beforeJson, ...body, version: body.version + 1 },
            requestId: c.var.requestId,
          },
        );
      } catch (e) {
        if (isUniqueViolation(e) && patchCfg.conflictMessage) {
          throw new ApiError("conflict", patchCfg.conflictMessage);
        }
        throw e;
      }

      const after = await db.prepare(selectOneSql).bind(id).first<TRow>();
      return c.json({ [cfg.itemKey]: after ? cfg.toJson(after) : null });
    });
  }

  app.delete(`${cfg.basePath}/:id`, async (c) => {
    const id = c.req.param("id");
    const db = c.env.DB;
    const before = await db.prepare(selectOneSql).bind(id).first<TRow>();
    if (!before) throw new ApiError("not_found", `No such ${cfg.noun}.`);
    cfg.authorizeMutation?.(before, c.var.user.userId, "delete");

    await db.batch([
      db.prepare(deleteSql).bind(id),
      auditStatement(db, {
        userId: c.var.user.userId,
        feature: cfg.feature,
        action: "delete",
        tableName: cfg.table,
        recordId: id,
        before: cfg.toJson(before),
        requestId: c.var.requestId,
      }),
    ]);
    return c.body(null, 204);
  });
}
