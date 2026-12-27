import { Hono } from "hono";
import { z } from "zod";
import { mountCrudResource } from "../../../worker/db/crud";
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

const tickerField = z.string().trim().max(20).transform((s) => (s === "" ? null : s.toUpperCase())).nullish();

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

mountCrudResource(polyApp, {
  basePath: "/links",
  listKey: "links",
  itemKey: "link",
  noun: "link",
  feature: "poly",
  table: "poly_links",
  pkColumn: "link_id",
  idPrefix: "ply",
  selectSql: SELECT,
  tableAlias: "l",
  orderBy: "l.created_at DESC",
  limit: 200,
  listFilter: (c) => {
    const ticker = (c.req.query("ticker") ?? "").trim().toUpperCase();
    return ticker ? { whereSql: "l.ticker = ?", binds: [ticker] } : {};
  },
  toJson: (r: PolyLinkRow): PolyLink => ({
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
  }),
  createSchema,
  insertColumns: ["ticker", "event_slug", "event_title", "market_id", "question", "clob_token_id", "role", "direction", "note"],
  toInsertValues: (body, { id }) => {
    const ticker = body.ticker ?? null;
    const note = body.note || null;
    return {
      values: [
        ticker,
        body.eventSlug,
        body.eventTitle,
        body.marketId || null,
        body.question,
        body.clobTokenId || null,
        body.role,
        body.direction,
        note,
      ],
      auditAfter: { linkId: id, ticker, eventSlug: body.eventSlug, question: body.question, role: body.role, direction: body.direction, note },
    };
  },
  patch: {
    schema: patchSchema,
    toSet: (body) => {
      const set: Record<string, string | number | null> = {};
      if (body.ticker !== undefined) set["ticker"] = body.ticker ?? null;
      if (body.role !== undefined) set["role"] = body.role;
      if (body.direction !== undefined) set["direction"] = body.direction;
      if (body.note !== undefined) set["note"] = body.note || null;
      return set;
    },
    auditAfter: (before, body, set) => ({ ...before, ...set, version: body.version + 1 }),
  },
});
