import { Hono } from "hono";
import { z } from "zod";
import { requireRole } from "../../worker/auth/middleware";
import { versionedUpdate, writeWithAudit } from "../../worker/db/audit";
import { ApiError } from "../../worker/errors";
import type { AppEnv } from "../../worker/types";
import { exchangeToMic } from "./exchanges";
import { isUniqueViolation, newId, parseBody, parseLimit } from "./http";

export interface SecurityRow {
  security_id: string;
  symbol: string;
  exchange: string;
  name: string;
  asset_class: string;
  currency: string;
  isin: string | null;
  active: number;
  version: number;
}

export const SECURITY_COLUMNS = "security_id, symbol, exchange, name, asset_class, currency, isin, active, version";

/** What search returns. */
export interface SecuritySummary {
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  assetClass: string;
  currency: string;
}

/** Full row, as returned by resolve, create and update. */
export interface SecurityDetail extends SecuritySummary {
  isin: string | null;
  active: boolean;
  version: number;
}

const summary = (r: SecurityRow): SecuritySummary => ({
  securityId: r.security_id,
  symbol: r.symbol,
  exchange: r.exchange,
  name: r.name,
  assetClass: r.asset_class,
  currency: r.currency,
});
export const detail = (r: SecurityRow): SecurityDetail => ({
  ...summary(r),
  isin: r.isin,
  active: r.active === 1,
  version: r.version,
});

const ASSET_CLASSES = ["equity", "etf", "option", "future", "fx", "cash", "bond"] as const;

const symbolField = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9][A-Z0-9._\-/]{0,19}$/, "Use up to 20 letters, digits or . _ - /"));
const exchangeField = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9]{3,12}$/, "Exchange is a MIC such as XNAS"));
const isinField = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/, "ISIN is 12 characters, e.g. US5949181045"));

const createSchema = z.strictObject({
  symbol: symbolField,
  exchange: exchangeField,
  name: z.string().trim().min(1).max(200),
  assetClass: z.enum(ASSET_CLASSES),
  currency: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{3}$/, "Currency is a 3-letter ISO code")),
  isin: isinField.nullish(),
});

// Symbol, exchange and currency are not editable: a ticker change is a corporate action,
// and changing currency under booked trades would silently change their meaning.
const patchSchema = z
  .strictObject({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(200).optional(),
    assetClass: z.enum(ASSET_CLASSES).optional(),
    isin: isinField.nullable().optional(),
    active: z.boolean().optional(),
  })
  .refine((b) => Object.keys(b).some((k) => k !== "version"), "Nothing to change.");

/** Escapes LIKE wildcards (ESCAPE '\'). */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * FTS5 query from free text: each word (letters and digits only, so no FTS syntax can
 * be injected) becomes a quoted prefix term, all must match. Null when nothing is left.
 */
export function ftsQuery(q: string): string | null {
  const tokens = q.match(/[\p{L}\p{N}]+/gu);
  return tokens && tokens.length > 0 ? tokens.map((t) => `"${t}"*`).join(" ") : null;
}

export const securitiesApp = new Hono<AppEnv>();

// GET /api/securities?includeInactive=1&limit=&offset=  (default limit 200, max 1000)
// Full rows ordered by symbol, exchange. Active securities only unless includeInactive=1.
securitiesApp.get("/", async (c) => {
  const limit = parseLimit(c.req.query("limit"), 200, 1000);
  const rawOffset = c.req.query("offset");
  if (rawOffset !== undefined && rawOffset !== "" && !/^\d+$/.test(rawOffset)) {
    throw new ApiError("bad_request", "offset must be a whole number from 0.");
  }
  const offset = rawOffset ? Number(rawOffset) : 0;
  const includeInactive = c.req.query("includeInactive") === "1";
  const { results } = await c.env.DB
    .prepare(
      `SELECT ${SECURITY_COLUMNS} FROM securities ${includeInactive ? "" : "WHERE active = 1"}
        ORDER BY symbol, exchange LIMIT ? OFFSET ?`,
    )
    .bind(limit, offset)
    .all<SecurityRow>();
  return c.json(results.map(detail));
});

// GET /api/securities/search?q=&limit=  (default 10, max 25)
// Symbol prefix matches first (exact symbol, then shorter, then alphabetical),
// then FTS5 matches on symbol, name and ISIN ranked by bm25. Active securities only.
securitiesApp.get("/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  const limit = parseLimit(c.req.query("limit"), 10, 25);
  if (q === "") return c.json([] satisfies SecuritySummary[]);
  const db = c.env.DB;

  const upper = q.toUpperCase();
  const { results: prefixRows } = await db
    .prepare(
      `SELECT ${SECURITY_COLUMNS} FROM securities
        WHERE active = 1 AND symbol LIKE ? ESCAPE '\\'
        ORDER BY (symbol = ?) DESC, length(symbol), symbol, exchange
        LIMIT ?`,
    )
    .bind(`${likeEscape(upper)}%`, upper, limit)
    .all<SecurityRow>();
  const rows = [...prefixRows];

  const match = ftsQuery(q);
  if (match && rows.length < limit) {
    const { results: ftsRows } = await db
      .prepare(
        `SELECT ${SECURITY_COLUMNS.split(", ").map((col) => `s.${col}`).join(", ")}
           FROM securities_fts
           JOIN securities s ON s.security_id = securities_fts.security_id
          WHERE securities_fts MATCH ? AND s.active = 1
          ORDER BY securities_fts.rank, s.symbol, s.exchange
          LIMIT ?`,
      )
      .bind(match, limit)
      .all<SecurityRow>();
    const seen = new Set(rows.map((r) => r.security_id));
    for (const r of ftsRows) {
      if (rows.length >= limit) break;
      if (!seen.has(r.security_id)) rows.push(r);
    }
  }
  return c.json(rows.map(summary));
});

// GET /api/securities/resolve/:symbol  — SYMBOL or EXCHANGE:SYMBOL (MIC or a common prefix).
// Returns every match (a symbol can exist on several exchanges), active ones first, then by
// exchange. The browser takes the first ACTIVE one; if none is active it treats the word as
// not a ticker. 404 when nothing matches at all.
securitiesApp.get("/resolve/:symbol", async (c) => {
  const raw = c.req.param("symbol").trim();
  const colon = raw.indexOf(":");
  const exchange = colon >= 0 ? exchangeToMic(raw.slice(0, colon).trim()) : null;
  const symbol = (colon >= 0 ? raw.slice(colon + 1) : raw).trim().toUpperCase();
  if (symbol === "" || symbol.length > 20 || (exchange !== null && exchange === "")) {
    throw new ApiError("not_found", "No such security.");
  }
  const { results } = await c.env.DB
    .prepare(
      `SELECT ${SECURITY_COLUMNS} FROM securities
        WHERE symbol = ? AND (? IS NULL OR exchange = ?)
        ORDER BY active DESC, exchange`,
    )
    .bind(symbol, exchange, exchange)
    .all<SecurityRow>();
  if (results.length === 0) throw new ApiError("not_found", "No such security.");
  return c.json(results.map(detail));
});

// POST /api/securities  (admin)
securitiesApp.post("/", requireRole("admin"), async (c) => {
  const body = await parseBody(c.req.raw, createSchema);
  const db = c.env.DB;
  const id = newId("sec");
  const isin = body.isin ?? null;
  const duplicate = () => new ApiError("conflict", `${body.symbol} already exists on ${body.exchange}.`);

  const existing = await db
    .prepare("SELECT 1 AS x FROM securities WHERE symbol = ? AND exchange = ?")
    .bind(body.symbol, body.exchange)
    .first();
  if (existing) throw duplicate();

  const created = {
    securityId: id,
    symbol: body.symbol,
    exchange: body.exchange,
    name: body.name,
    assetClass: body.assetClass,
    currency: body.currency,
    isin,
    active: true,
    version: 1,
  } satisfies SecurityDetail;
  try {
    await writeWithAudit(db, {
      statements: [
        db
          .prepare(
            `INSERT INTO securities (security_id, symbol, exchange, name, asset_class, currency, isin)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(id, body.symbol, body.exchange, body.name, body.assetClass, body.currency, isin),
      ],
      audit: {
        userId: c.var.user.userId,
        feature: "securities",
        action: "create",
        tableName: "securities",
        recordId: id,
        after: created,
        requestId: c.var.requestId,
      },
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw duplicate();
    throw e;
  }
  return c.json(created, 201);
});

// PATCH /api/securities/:id  (admin, versioned: 409 when the version is stale)
securitiesApp.patch("/:id", requireRole("admin"), async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c.req.raw, patchSchema);
  const db = c.env.DB;
  const before = await db
    .prepare(`SELECT ${SECURITY_COLUMNS} FROM securities WHERE security_id = ?`)
    .bind(id)
    .first<SecurityRow>();
  if (!before) throw new ApiError("not_found", "No such security.");

  const set: Record<string, string | number | null> = {};
  if (body.name !== undefined) set["name"] = body.name;
  if (body.assetClass !== undefined) set["asset_class"] = body.assetClass;
  if (body.isin !== undefined) set["isin"] = body.isin;
  if (body.active !== undefined) set["active"] = body.active ? 1 : 0;

  await versionedUpdate(
    db,
    { table: "securities", pkColumn: "security_id", id, expectedVersion: body.version, set },
    {
      userId: c.var.user.userId,
      feature: "securities",
      action: "update",
      tableName: "securities",
      recordId: id,
      before: detail(before),
      after: { ...detail(before), ...Object.fromEntries(Object.entries(body).filter(([k]) => k !== "version")), version: body.version + 1 },
      requestId: c.var.requestId,
    },
  );
  const after = await db
    .prepare(`SELECT ${SECURITY_COLUMNS} FROM securities WHERE security_id = ?`)
    .bind(id)
    .first<SecurityRow>();
  return c.json(after ? detail(after) : null);
});

const promoteSchema = z.strictObject({
  symbol: symbolField,
  exchange: exchangeField,
  name: z.string().trim().min(1).max(200),
  assetClass: z.enum(["equity", "etf"]),
  currency: createSchema.shape.currency,
});

// POST /api/securities/promote  (trade or admin)
// Same contract as POST /api/directory/:directoryId/promote, but the app sends the ticker from its
// own local directory. 200 with the existing row (unchanged, even if inactive), or 201 with a new one.
securitiesApp.post("/promote", requireRole("trade"), async (c) => {
  const body = await parseBody(c.req.raw, promoteSchema);
  const db = c.env.DB;
  const readExisting = () =>
    db
      .prepare(`SELECT ${SECURITY_COLUMNS} FROM securities WHERE symbol = ? AND exchange = ?`)
      .bind(body.symbol, body.exchange)
      .first<SecurityRow>();

  const existing = await readExisting();
  if (existing) return c.json(detail(existing), 200);

  const id = newId("sec");
  const created = {
    securityId: id,
    symbol: body.symbol,
    exchange: body.exchange,
    name: body.name,
    assetClass: body.assetClass,
    currency: body.currency,
    isin: null,
    active: true,
    version: 1,
  } satisfies SecurityDetail;
  try {
    await writeWithAudit(db, {
      statements: [
        db
          .prepare(
            `INSERT INTO securities (security_id, symbol, exchange, name, asset_class, currency, isin)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(id, body.symbol, body.exchange, body.name, body.assetClass, body.currency, null),
      ],
      audit: {
        userId: c.var.user.userId,
        feature: "securities",
        action: "create",
        tableName: "securities",
        recordId: id,
        after: created,
        requestId: c.var.requestId,
      },
    });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const raced = await readExisting();
    if (!raced) throw e;
    return c.json(detail(raced), 200);
  }
  return c.json(created, 201);
});
