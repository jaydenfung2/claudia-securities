import { Hono } from "hono";
import { z } from "zod";
import { newId, parseBody } from "../../../core/api/http";
import { auditStatement, writeWithAudit } from "../../../worker/db/audit";
import { ApiError } from "../../../worker/errors";
import type { AppEnv } from "../../../worker/types";

export const PIN_SENTIMENTS = ["bull", "bear", "catalyst", "risk", "info"] as const;
export type PinSentiment = (typeof PIN_SENTIMENTS)[number];

export interface NewsPin {
  pinId: string;
  ticker: string | null;
  title: string;
  url: string | null;
  source: string;
  publishedAt: string | null;
  sentiment: PinSentiment;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

interface PinRow {
  pin_id: string;
  ticker: string | null;
  title: string;
  url: string | null;
  source: string;
  published_at: string | null;
  sentiment: PinSentiment;
  note: string | null;
  created_by: string;
  initials: string | null;
  created_at: string;
  version: number;
}

const SELECT = `SELECT p.pin_id, p.ticker, p.title, p.url, p.source, p.published_at,
                       p.sentiment, p.note, p.created_by, u.initials, p.created_at, p.version
                  FROM news_pins p
                  LEFT JOIN users u ON u.user_id = p.created_by`;

const toJson = (r: PinRow): NewsPin => ({
  pinId: r.pin_id,
  ticker: r.ticker,
  title: r.title,
  url: r.url,
  source: r.source,
  publishedAt: r.published_at,
  sentiment: r.sentiment,
  note: r.note,
  createdBy: r.initials ?? r.created_by,
  createdAt: r.created_at,
  version: r.version,
});

const createSchema = z.strictObject({
  ticker: z
    .string()
    .trim()
    .max(20)
    .transform((s) => (s === "" ? null : s.toUpperCase()))
    .nullish(),
  title: z.string().trim().min(1).max(400),
  url: z
    .string()
    .trim()
    .max(1000)
    .refine((u) => /^https?:\/\//i.test(u), "URL must start with http:// or https://")
    .nullish(),
  source: z.string().trim().min(1).max(120),
  publishedAt: z.string().trim().max(40).nullish(),
  sentiment: z.enum(PIN_SENTIMENTS).default("info"),
  note: z.string().trim().max(1000).nullish(),
});

export const newsApp = new Hono<AppEnv>();

// GET /api/news/pins?ticker=
newsApp.get("/pins", async (c) => {
  const ticker = (c.req.query("ticker") ?? "").trim().toUpperCase();
  const stmt = ticker
    ? c.env.DB.prepare(`${SELECT} WHERE p.ticker = ? ORDER BY p.created_at DESC LIMIT 200`).bind(ticker)
    : c.env.DB.prepare(`${SELECT} ORDER BY p.created_at DESC LIMIT 200`);
  const { results } = await stmt.all<PinRow>();
  return c.json({ pins: results.map(toJson) });
});

// POST /api/news/pins
newsApp.post("/pins", async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("nws");
  const now = new Date().toISOString();
  const ticker = body.ticker ?? null;
  const url = body.url ?? null;
  const pub = body.publishedAt || null;
  const note = body.note || null;
  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO news_pins (pin_id, ticker, title, url, source, published_at, sentiment, note, created_by, created_at, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .bind(id, ticker, body.title, url, body.source, pub, body.sentiment, note, c.var.user.userId, now),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "news",
      action: "create",
      tableName: "news_pins",
      recordId: id,
      after: { pinId: id, ticker, title: body.title, source: body.source, sentiment: body.sentiment },
      requestId: c.var.requestId,
    },
  });
  const row = await db.prepare(`${SELECT} WHERE p.pin_id = ?`).bind(id).first<PinRow>();
  if (!row) throw new ApiError("internal", "Pin was not saved.");
  return c.json({ pin: toJson(row) }, 201);
});

// DELETE /api/news/pins/:id
newsApp.delete("/pins/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const before = await db.prepare(`${SELECT} WHERE p.pin_id = ?`).bind(id).first<PinRow>();
  if (!before) throw new ApiError("not_found", "No such pin.");
  await db.batch([
    db.prepare("DELETE FROM news_pins WHERE pin_id = ?").bind(id),
    auditStatement(db, {
      userId: c.var.user.userId,
      feature: "news",
      action: "delete",
      tableName: "news_pins",
      recordId: id,
      before: toJson(before),
      requestId: c.var.requestId,
    }),
  ]);
  return c.body(null, 204);
});
