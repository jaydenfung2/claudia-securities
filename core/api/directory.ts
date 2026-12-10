import { Hono } from "hono";
import { requireRole } from "../../worker/auth/middleware";
import { writeWithAudit } from "../../worker/db/audit";
import { ApiError } from "../../worker/errors";
import type { AppEnv } from "../../worker/types";
import type { DirectoryHit, PromotedSecurity } from "../../shared/api/directory";
import { isUniqueViolation, newId, parseLimit } from "./http";
import { ftsQuery } from "./securities";

interface HitRow {
  directory_id: string;
  symbol: string;
  exchange: string;
  name: string;
  asset_class: "equity" | "etf";
  currency: string;
  security_id: string | null;
}

interface DirectoryRow {
  directory_id: string;
  symbol: string;
  exchange: string;
  name: string;
  asset_class: "equity" | "etf";
  currency: string;
  active: number;
}

interface SecurityRow {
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

const SECURITY_COLUMNS = "security_id, symbol, exchange, name, asset_class, currency, isin, active, version";

const toHit = (r: HitRow): DirectoryHit => ({
  directoryId: r.directory_id,
  symbol: r.symbol,
  exchange: r.exchange,
  name: r.name,
  assetClass: r.asset_class,
  currency: r.currency,
  securityId: r.security_id,
});

const toPromoted = (r: SecurityRow): PromotedSecurity => ({
  securityId: r.security_id,
  symbol: r.symbol,
  exchange: r.exchange,
  name: r.name,
  assetClass: r.asset_class,
  currency: r.currency,
  isin: r.isin,
  active: r.active === 1,
  version: r.version,
});

/** Escapes LIKE wildcards (ESCAPE '\'). */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const HIT_COLUMNS = `d.directory_id, d.symbol, d.exchange, d.name, d.asset_class, d.currency, s.security_id`;
const HIT_FROM = `security_directory d
  LEFT JOIN securities s ON s.symbol = d.symbol AND s.exchange = d.exchange`;

export const directoryApp = new Hono<AppEnv>();

// GET /api/directory/search?q=&limit=  (default 10, max 25)
// Active rows only: exact symbol, then symbol prefix (shorter first, then alphabetical), then
// FTS5 matches on symbol and name ranked by bm25. Each hit carries the securityId if promoted.
directoryApp.get("/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  const limit = parseLimit(c.req.query("limit"), 10, 25);
  if (q === "") return c.json([] satisfies DirectoryHit[]);
  const db = c.env.DB;

  const upper = q.toUpperCase();
  const { results: prefixRows } = await db
    .prepare(
      `SELECT ${HIT_COLUMNS} FROM ${HIT_FROM}
        WHERE d.active = 1 AND d.symbol LIKE ? ESCAPE '\\'
        ORDER BY (d.symbol = ?) DESC, length(d.symbol), d.symbol, d.exchange
        LIMIT ?`,
    )
    .bind(`${likeEscape(upper)}%`, upper, limit)
    .all<HitRow>();
  const rows = [...prefixRows];

  const match = ftsQuery(q);
  if (match && rows.length < limit) {
    const { results: ftsRows } = await db
      .prepare(
        `SELECT ${HIT_COLUMNS}
           FROM security_directory_fts f
           JOIN security_directory d ON d.directory_id = f.directory_id
           LEFT JOIN securities s ON s.symbol = d.symbol AND s.exchange = d.exchange
          WHERE security_directory_fts MATCH ? AND d.active = 1
          ORDER BY bm25(security_directory_fts), d.symbol, d.exchange
          LIMIT ?`,
      )
      .bind(match, limit)
      .all<HitRow>();
    const seen = new Set(rows.map((r) => r.directory_id));
    for (const r of ftsRows) {
      if (rows.length >= limit) break;
      if (!seen.has(r.directory_id)) rows.push(r);
    }
  }
  return c.json(rows.map(toHit));
});

// POST /api/directory/:directoryId/promote  (trade or admin)
// 200 with the existing securities row (unchanged, even if inactive), or 201 with a new one.
directoryApp.post("/:directoryId/promote", requireRole("trade"), async (c) => {
  let directoryId: string;
  try {
    directoryId = decodeURIComponent(c.req.param("directoryId"));
  } catch {
    throw new ApiError("not_found", "No such directory entry.");
  }
  const db = c.env.DB;

  const row = await db
    .prepare(
      `SELECT directory_id, symbol, exchange, name, asset_class, currency, active
         FROM security_directory WHERE directory_id = ?`,
    )
    .bind(directoryId)
    .first<DirectoryRow>();
  if (!row) throw new ApiError("not_found", "No such directory entry.");

  const readExisting = () =>
    db
      .prepare(`SELECT ${SECURITY_COLUMNS} FROM securities WHERE symbol = ? AND exchange = ?`)
      .bind(row.symbol, row.exchange)
      .first<SecurityRow>();

  const existing = await readExisting();
  if (existing) return c.json(toPromoted(existing), 200);
  if (row.active !== 1) throw new ApiError("not_found", "No such directory entry.");

  const id = newId("sec");
  const created: PromotedSecurity = {
    securityId: id,
    symbol: row.symbol,
    exchange: row.exchange,
    name: row.name,
    assetClass: row.asset_class,
    currency: row.currency,
    isin: null,
    active: true,
    version: 1,
  };
  try {
    await writeWithAudit(db, {
      statements: [
        db
          .prepare(
            `INSERT INTO securities (security_id, symbol, exchange, name, asset_class, currency, isin)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(id, row.symbol, row.exchange, row.name, row.asset_class, row.currency, null),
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
    return c.json(toPromoted(raced), 200);
  }
  return c.json(created, 201);
});
