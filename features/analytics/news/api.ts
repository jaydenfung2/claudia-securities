import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource } from "../../../worker/db/crud";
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

const createSchema = z.strictObject({
  ticker: z.string().trim().max(20).transform((s) => (s === "" ? null : s.toUpperCase())).nullish(),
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

mountCrudResource(newsApp, {
  basePath: "/pins",
  listKey: "pins",
  itemKey: "pin",
  noun: "pin",
  feature: "news",
  table: "news_pins",
  pkColumn: "pin_id",
  idPrefix: "nws",
  selectSql: SELECT,
  tableAlias: "p",
  orderBy: "p.created_at DESC",
  limit: 200,
  listFilter: (c) => {
    const ticker = (c.req.query("ticker") ?? "").trim().toUpperCase();
    return ticker ? { whereSql: "p.ticker = ?", binds: [ticker] } : {};
  },
  toJson: (r: PinRow): NewsPin => ({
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
  }),
  createSchema,
  insertColumns: ["ticker", "title", "url", "source", "published_at", "sentiment", "note"],
  toInsertValues: (body, { id }) => {
    const ticker = body.ticker ?? null;
    return {
      values: [ticker, body.title, body.url ?? null, body.source, body.publishedAt || null, body.sentiment, body.note || null],
      auditAfter: { pinId: id, ticker, title: body.title, source: body.source, sentiment: body.sentiment },
    };
  },
});
