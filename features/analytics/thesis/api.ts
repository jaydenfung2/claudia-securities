import { Hono } from "hono";
import { z } from "zod";
import { newId, parseBody } from "../../../core/api/http";
import { isIsoDate } from "../../../core/api/trades";
import { auditStatement, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";
import { parseSnapshot } from "./thesisMath";
import {
  CATALYST_IMPACTS,
  CATALYST_STATUSES,
  STANCES,
  type CatalystImpact,
  type CatalystStatus,
  type Conviction,
  type Stance,
  type ThesisCatalyst,
  type ThesisMemo,
} from "./types";

interface MemoRow {
  memo_id: string;
  symbol: string;
  stance: Stance;
  conviction: number;
  target_price: number | null;
  bull_case: string;
  base_case: string;
  bear_case: string;
  variant_perception: string;
  key_risks: string;
  kill_criteria: string;
  snapshot_json: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

interface CatalystRow {
  catalyst_id: string;
  symbol: string;
  title: string;
  expected_date: string;
  impact: CatalystImpact;
  status: CatalystStatus;
  linked_ref: string | null;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT_MEMOS = `SELECT m.memo_id, m.symbol, m.stance, m.conviction, m.target_price,
                             m.bull_case, m.base_case, m.bear_case, m.variant_perception,
                             m.key_risks, m.kill_criteria, m.snapshot_json,
                             m.created_by, u.initials, m.created_at, m.version
                        FROM thesis_memos m
                        LEFT JOIN users u ON u.user_id = m.created_by`;

const SELECT_CATALYSTS = `SELECT c.catalyst_id, c.symbol, c.title, c.expected_date, c.impact,
                                 c.status, c.linked_ref, c.note,
                                 c.created_by, u.initials, c.created_at, c.version
                            FROM thesis_catalysts c
                            LEFT JOIN users u ON u.user_id = c.created_by`;

function memoToJson(r: MemoRow): ThesisMemo {
  return {
    memoId: r.memo_id,
    symbol: r.symbol,
    stance: r.stance,
    conviction: r.conviction as Conviction,
    targetPrice: r.target_price,
    bullCase: r.bull_case,
    baseCase: r.base_case,
    bearCase: r.bear_case,
    variantPerception: r.variant_perception,
    keyRisks: r.key_risks,
    killCriteria: r.kill_criteria,
    snapshot: parseSnapshot(r.snapshot_json),
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

function catalystToJson(r: CatalystRow): ThesisCatalyst {
  return {
    catalystId: r.catalyst_id,
    symbol: r.symbol,
    title: r.title,
    expectedDate: r.expected_date,
    impact: r.impact,
    status: r.status,
    linkedRef: r.linked_ref,
    note: r.note,
    createdBy: r.initials ?? r.created_by,
    createdAt: r.created_at,
    version: r.version,
  };
}

const symbolField = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .transform((s) => s.toUpperCase());

const snapshotSchema = z.strictObject({
  price: z.number().finite().nonnegative().nullable(),
  currency: z.string().trim().min(1).max(10).nullish(),
  capturedAt: z.string().trim().min(1).max(40),
});

const dateField = z.string().trim().refine(isIsoDate, "Use a real date as YYYY-MM-DD.");

const createMemoSchema = z.strictObject({
  symbol: symbolField,
  stance: z.enum(STANCES),
  conviction: z.number().int().min(1).max(5),
  targetPrice: z.number().finite().positive().nullish(),
  bullCase: z.string().max(4000).default(""),
  baseCase: z.string().max(4000).default(""),
  bearCase: z.string().max(4000).default(""),
  variantPerception: z.string().max(4000).default(""),
  keyRisks: z.string().max(4000).default(""),
  killCriteria: z.string().max(4000).default(""),
  snapshot: snapshotSchema.nullish(),
});

const patchMemoSchema = z
  .strictObject({
    version: z.number().int().min(1),
    symbol: symbolField.optional(),
    stance: z.enum(STANCES).optional(),
    conviction: z.number().int().min(1).max(5).optional(),
    targetPrice: z.number().finite().positive().nullable().optional(),
    bullCase: z.string().max(4000).optional(),
    baseCase: z.string().max(4000).optional(),
    bearCase: z.string().max(4000).optional(),
    variantPerception: z.string().max(4000).optional(),
    keyRisks: z.string().max(4000).optional(),
    killCriteria: z.string().max(4000).optional(),
    snapshot: snapshotSchema.nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

const createCatalystSchema = z.strictObject({
  symbol: symbolField,
  title: z.string().trim().min(1).max(200),
  expectedDate: dateField,
  impact: z.enum(CATALYST_IMPACTS),
  status: z.enum(CATALYST_STATUSES).default("upcoming"),
  linkedRef: z.string().trim().max(200).nullish(),
  note: z.string().trim().max(1000).nullish(),
});

const patchCatalystSchema = z
  .strictObject({
    version: z.number().int().min(1),
    symbol: symbolField.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    expectedDate: dateField.optional(),
    impact: z.enum(CATALYST_IMPACTS).optional(),
    status: z.enum(CATALYST_STATUSES).optional(),
    linkedRef: z.string().trim().max(200).nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const thesisApp = new Hono<AppEnv>();

// GET /api/thesis/memos
thesisApp.get("/memos", async (c) => {
  const symbolParam = c.req.query("symbol")?.trim().toUpperCase();
  const stanceParam = c.req.query("stance")?.trim().toLowerCase();
  const clauses: string[] = [];
  const binds: string[] = [];

  if (symbolParam) {
    clauses.push("m.symbol = ?");
    binds.push(symbolParam);
  }
  if (stanceParam && stanceParam !== "all") {
    if (!STANCES.includes(stanceParam as Stance)) {
      throw new ApiError("bad_request", `Invalid stance: ${stanceParam}.`);
    }
    clauses.push("m.stance = ?");
    binds.push(stanceParam);
  }

  const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
  const sql = `${SELECT_MEMOS}${where} ORDER BY m.created_at DESC`;
  const stmt = c.env.DB.prepare(sql);
  const { results } = await (binds.length > 0 ? stmt.bind(...binds) : stmt).all<MemoRow>();
  return c.json({ memos: results.map(memoToJson) });
});

// POST /api/thesis/memos
thesisApp.post("/memos", async (c) => {
  const body = await parseBody(c.req.raw, createMemoSchema);
  const db = c.env.DB;
  const id = newId("thm");
  const now = new Date().toISOString();
  const targetPrice = body.targetPrice ?? null;
  const snapshotJson = body.snapshot ? JSON.stringify(body.snapshot) : null;

  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO thesis_memos (
             memo_id, symbol, stance, conviction, target_price,
             bull_case, base_case, bear_case, variant_perception,
             key_risks, kill_criteria, snapshot_json, created_by, created_at, version
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .bind(
          id,
          body.symbol,
          body.stance,
          body.conviction,
          targetPrice,
          body.bullCase,
          body.baseCase,
          body.bearCase,
          body.variantPerception,
          body.keyRisks,
          body.killCriteria,
          snapshotJson,
          c.var.user.userId,
          now,
        ),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "thesis",
      action: "create",
      tableName: "thesis_memos",
      recordId: id,
      after: { memoId: id, ...body, targetPrice, snapshot: body.snapshot ?? null },
      requestId: c.var.requestId,
    },
  });

  const row = await db.prepare(`${SELECT_MEMOS} WHERE m.memo_id = ?`).bind(id).first<MemoRow>();
  if (!row) throw new ApiError("internal", "Memo was not saved.");
  return c.json({ memo: memoToJson(row) }, 201);
});

// PATCH /api/thesis/memos/:id
thesisApp.patch("/memos/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchMemoSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT_MEMOS} WHERE m.memo_id = ?`).bind(id).first<MemoRow>();
  if (!before) throw new ApiError("not_found", "No such thesis memo.");

  const set: Record<string, string | number | null> = {};
  if (body.symbol !== undefined) set["symbol"] = body.symbol;
  if (body.stance !== undefined) set["stance"] = body.stance;
  if (body.conviction !== undefined) set["conviction"] = body.conviction;
  if (body.targetPrice !== undefined) set["target_price"] = body.targetPrice;
  if (body.bullCase !== undefined) set["bull_case"] = body.bullCase;
  if (body.baseCase !== undefined) set["base_case"] = body.baseCase;
  if (body.bearCase !== undefined) set["bear_case"] = body.bearCase;
  if (body.variantPerception !== undefined) set["variant_perception"] = body.variantPerception;
  if (body.keyRisks !== undefined) set["key_risks"] = body.keyRisks;
  if (body.killCriteria !== undefined) set["kill_criteria"] = body.killCriteria;
  if (body.snapshot !== undefined) set["snapshot_json"] = body.snapshot ? JSON.stringify(body.snapshot) : null;

  const beforeJson = memoToJson(before);
  await versionedUpdate(
    db,
    { table: "thesis_memos", pkColumn: "memo_id", id, expectedVersion: body.version, set },
    {
      userId: c.var.user.userId,
      feature: "thesis",
      action: "update",
      tableName: "thesis_memos",
      recordId: id,
      before: beforeJson,
      after: { ...beforeJson, ...body, version: body.version + 1 },
      requestId: c.var.requestId,
    },
  );

  const after = await db.prepare(`${SELECT_MEMOS} WHERE m.memo_id = ?`).bind(id).first<MemoRow>();
  return c.json({ memo: after ? memoToJson(after) : null });
});

// DELETE /api/thesis/memos/:id
thesisApp.delete("/memos/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT_MEMOS} WHERE m.memo_id = ?`).bind(id).first<MemoRow>();
  if (!before) throw new ApiError("not_found", "No such thesis memo.");
  await db.batch([
    db.prepare("DELETE FROM thesis_memos WHERE memo_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "thesis",
      action: "delete",
      tableName: "thesis_memos",
      recordId: id,
      before: memoToJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});

// GET /api/thesis/catalysts
thesisApp.get("/catalysts", async (c) => {
  const symbolParam = c.req.query("symbol")?.trim().toUpperCase();
  const statusParam = c.req.query("status")?.trim().toLowerCase();
  const clauses: string[] = [];
  const binds: string[] = [];

  if (symbolParam) {
    clauses.push("c.symbol = ?");
    binds.push(symbolParam);
  }
  if (statusParam && statusParam !== "all") {
    if (!CATALYST_STATUSES.includes(statusParam as CatalystStatus)) {
      throw new ApiError("bad_request", `Invalid status: ${statusParam}.`);
    }
    clauses.push("c.status = ?");
    binds.push(statusParam);
  }

  const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
  const sql = `${SELECT_CATALYSTS}${where} ORDER BY c.expected_date ASC, c.created_at DESC`;
  const stmt = c.env.DB.prepare(sql);
  const { results } = await (binds.length > 0 ? stmt.bind(...binds) : stmt).all<CatalystRow>();
  return c.json({ catalysts: results.map(catalystToJson) });
});

// POST /api/thesis/catalysts
thesisApp.post("/catalysts", async (c) => {
  const body = await parseBody(c.req.raw, createCatalystSchema);
  const db = c.env.DB;
  const id = newId("cat");
  const now = new Date().toISOString();
  const linkedRef = body.linkedRef || null;
  const note = body.note || null;

  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO thesis_catalysts (
             catalyst_id, symbol, title, expected_date, impact, status,
             linked_ref, note, created_by, created_at, version
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .bind(id, body.symbol, body.title, body.expectedDate, body.impact, body.status, linkedRef, note, c.var.user.userId, now),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "thesis",
      action: "create",
      tableName: "thesis_catalysts",
      recordId: id,
      after: { catalystId: id, ...body, linkedRef, note },
      requestId: c.var.requestId,
    },
  });

  const row = await db.prepare(`${SELECT_CATALYSTS} WHERE c.catalyst_id = ?`).bind(id).first<CatalystRow>();
  if (!row) throw new ApiError("internal", "Catalyst was not saved.");
  return c.json({ catalyst: catalystToJson(row) }, 201);
});

// PATCH /api/thesis/catalysts/:id
thesisApp.patch("/catalysts/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchCatalystSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT_CATALYSTS} WHERE c.catalyst_id = ?`).bind(id).first<CatalystRow>();
  if (!before) throw new ApiError("not_found", "No such catalyst.");

  const set: Record<string, string | number | null> = {};
  if (body.symbol !== undefined) set["symbol"] = body.symbol;
  if (body.title !== undefined) set["title"] = body.title;
  if (body.expectedDate !== undefined) set["expected_date"] = body.expectedDate;
  if (body.impact !== undefined) set["impact"] = body.impact;
  if (body.status !== undefined) set["status"] = body.status;
  if (body.linkedRef !== undefined) set["linked_ref"] = body.linkedRef;
  if (body.note !== undefined) set["note"] = body.note;

  const beforeJson = catalystToJson(before);
  await versionedUpdate(
    db,
    { table: "thesis_catalysts", pkColumn: "catalyst_id", id, expectedVersion: body.version, set },
    {
      userId: c.var.user.userId,
      feature: "thesis",
      action: "update",
      tableName: "thesis_catalysts",
      recordId: id,
      before: beforeJson,
      after: { ...beforeJson, ...body, version: body.version + 1 },
      requestId: c.var.requestId,
    },
  );

  const after = await db.prepare(`${SELECT_CATALYSTS} WHERE c.catalyst_id = ?`).bind(id).first<CatalystRow>();
  return c.json({ catalyst: after ? catalystToJson(after) : null });
});

// DELETE /api/thesis/catalysts/:id
thesisApp.delete("/catalysts/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT_CATALYSTS} WHERE c.catalyst_id = ?`).bind(id).first<CatalystRow>();
  if (!before) throw new ApiError("not_found", "No such catalyst.");
  await db.batch([
    db.prepare("DELETE FROM thesis_catalysts WHERE catalyst_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "thesis",
      action: "delete",
      tableName: "thesis_catalysts",
      recordId: id,
      before: catalystToJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
