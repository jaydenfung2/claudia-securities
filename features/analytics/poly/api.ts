import { Hono } from "hono";
import { z } from "zod";
import { newId, parseBody } from "../../../core/api/http";
import { auditStatement, versionedUpdate, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";

export const POLY_ROLES = ["catalyst", "hedge", "macro", "thesis"] as const;
export const POLY_DIRECTIONS = ["yes", "no", "watch"] as const;

export type PolyLinkRole = (typeof POLY_ROLES)[number];
export type PolyLinkDirection = (typeof POLY_DIRECTIONS)[number];

export interface PolyLink {
  linkId: string;
  ticker: string | null;
  eventSlug: string;
  eventTitle: string;
  marketId: string | null;
  question: string;
  clobTokenId: string | null;
  role: PolyLinkRole;
  direction: PolyLinkDirection;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

interface PolyLinkRow {
  link_id: string;
  ticker: string | null;
  event_slug: string;
  event_title: string;
  market_id: string | null;
  question: string;
  clob_token_id: string | null;
  role: PolyLinkRole;
  direction: PolyLinkDirection;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT l.link_id, l.ticker, l.event_slug, l.event_title, l.market_id, l.question,
                       l.clob_token_id, l.role, l.direction, l.note, l.created_by, u.initials,
                       l.created_at, l.version
                  FROM poly_links l
                  LEFT JOIN users u ON u.user_id = l.created_by`;

const toJson = (r: PolyLinkRow): PolyLink => ({
  linkId: r.link_id,
  ticker: r.ticker,
  eventSlug: r.event_slug,
  eventTitle: r.event_title,
  marketId: r.market_id,
  question: r.question,
  clobTokenId: r.clob_token_id,
  role: r.role,
  direction: r.direction,
  note: r.note,
  createdBy: r.initials ?? r.created_by,
  createdAt: r.created_at,
  version: r.version,
});

const tickerField = z
  .string()
  .trim()
  .max(20)
  .transform((s) => (s === "" ? null : s.toUpperCase()))
  .nullish();

const createSchema = z.strictObject({
  ticker: tickerField,
  eventSlug: z.string().trim().min(1).max(200),
  eventTitle: z.string().trim().min(1).max(300),
  marketId: z.string().trim().max(120).nullish(),
  question: z.string().trim().min(1).max(400),
  clobTokenId: z.string().trim().max(120).nullish(),
  role: z.enum(POLY_ROLES).default("catalyst"),
  direction: z.enum(POLY_DIRECTIONS).default("watch"),
  note: z.string().trim().max(1000).nullish(),
});

const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    ticker: tickerField,
    role: z.enum(POLY_ROLES).optional(),
    direction: z.enum(POLY_DIRECTIONS).optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

export const polyApp = new Hono<AppEnv>();

// GET /api/poly/links?ticker=
polyApp.get("/links", async (c) => {
  const ticker = (c.req.query("ticker") ?? "").trim().toUpperCase();
  const stmt = ticker
    ? c.env.DB.prepare(`${SELECT} WHERE l.ticker = ? ORDER BY l.created_at DESC LIMIT 200`).bind(ticker)
    : c.env.DB.prepare(`${SELECT} ORDER BY l.created_at DESC LIMIT 200`);
  const { results } = await stmt.all<PolyLinkRow>();
  return c.json({ links: results.map(toJson) });
});

// POST /api/poly/links
polyApp.post("/links", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("ply");
  const ticker = body.ticker ?? null;
  const marketId = body.marketId || null;
  const clobTokenId = body.clobTokenId || null;
  const note = body.note || null;
  const now = new Date().toISOString();

  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO poly_links (link_id, ticker, event_slug, event_title, market_id, question, clob_token_id, role, direction, note, created_by, created_at, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .bind(id, ticker, body.eventSlug, body.eventTitle, marketId, body.question, clobTokenId, body.role, body.direction, note, c.var.user.userId, now),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "poly",
      action: "create",
      tableName: "poly_links",
      recordId: id,
      after: { linkId: id, ticker, eventSlug: body.eventSlug, question: body.question, role: body.role, direction: body.direction, note },
      requestId: c.var.requestId,
    },
  });
  const row = await db.prepare(`${SELECT} WHERE l.link_id = ?`).bind(id).first<PolyLinkRow>();
  if (!row) throw new ApiError("internal", "Link was not saved.");
  return c.json({ link: toJson(row) }, 201);
});

// PATCH /api/poly/links/:id
polyApp.patch("/links/:id", async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchSchema);
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE l.link_id = ?`).bind(id).first<PolyLinkRow>();
  if (!before) throw new ApiError("not_found", "No such link.");

  const set: Record<string, string | number | null> = {};
  if (body.ticker !== undefined) set["ticker"] = body.ticker ?? null;
  if (body.role !== undefined) set["role"] = body.role;
  if (body.direction !== undefined) set["direction"] = body.direction;
  if (body.note !== undefined) set["note"] = body.note || null;

  await versionedUpdate(
    db,
    { table: "poly_links", pkColumn: "link_id", id, expectedVersion: body.version, set },
    {
      userId: c.var.user.userId,
      feature: "poly",
      action: "update",
      tableName: "poly_links",
      recordId: id,
      before: toJson(before),
      after: { ...toJson(before), ...set, version: body.version + 1 },
      requestId: c.var.requestId,
    },
  );
  const after = await db.prepare(`${SELECT} WHERE l.link_id = ?`).bind(id).first<PolyLinkRow>();
  return c.json({ link: after ? toJson(after) : null });
});

// DELETE /api/poly/links/:id
polyApp.delete("/links/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE l.link_id = ?`).bind(id).first<PolyLinkRow>();
  if (!before) throw new ApiError("not_found", "No such link.");
  await db.batch([
    db.prepare("DELETE FROM poly_links WHERE link_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "poly",
      action: "delete",
      tableName: "poly_links",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
