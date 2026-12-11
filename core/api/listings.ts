import { Hono } from "hono";
import { listingIdOf, type Listing } from "../../shared/api/listings";
import { ApiError } from "../../worker/errors";
import type { AppEnv } from "../../worker/types";
import { exchangeToMic } from "./exchanges";

export const listingsApp = new Hono<AppEnv>();

interface Row {
  security_id: string | null;
  symbol: string;
  exchange: string;
  name: string;
  asset_class: string;
  currency: string;
  active: number;
}

const toListing = (r: Row, source: Listing["source"]): Listing => ({
  listingId: listingIdOf(r.exchange, r.symbol),
  symbol: r.symbol,
  exchange: r.exchange,
  name: r.name,
  assetClass: r.asset_class,
  currency: r.currency,
  securityId: r.security_id,
  active: r.active === 1,
  source,
});

/** "<MIC>:<SYMBOL>" into upper-case parts, or null when it is not that shape. */
export function parseListingId(id: string): { exchange: string; symbol: string } | null {
  const colon = id.indexOf(":");
  if (colon <= 0) return null;
  const exchange = id.slice(0, colon).trim().toUpperCase();
  const symbol = id.slice(colon + 1).trim().toUpperCase();
  if (exchange === "" || symbol === "" || symbol.length > 20) return null;
  return { exchange, symbol };
}

const SEC_SQL = `SELECT security_id, symbol, exchange, name, asset_class, currency, active FROM securities
                  WHERE symbol = ? AND (? IS NULL OR exchange = ?)`;
const DIR_SQL = `SELECT NULL AS security_id, symbol, exchange, name, asset_class, currency, active FROM security_directory
                  WHERE symbol = ? AND (? IS NULL OR exchange = ?)`;

/** Matching listings for a symbol (any exchange when `exchange` is null): securities first, directory rows only for pairs not in securities. */
async function lookup(db: D1Database, symbol: string, exchange: string | null): Promise<Listing[]> {
  const [secs, dirs] = await Promise.all([
    db.prepare(SEC_SQL).bind(symbol, exchange, exchange).all<Row>(),
    db.prepare(DIR_SQL).bind(symbol, exchange, exchange).all<Row>(),
  ]);
  const out = secs.results.map((r) => toListing(r, "securities"));
  const seen = new Set(out.map((l) => l.listingId));
  for (const r of dirs.results) {
    const l = toListing(r, "directory");
    if (!seen.has(l.listingId)) out.push(l);
  }
  return out.sort(
    (a, b) =>
      Number(b.active) - Number(a.active) ||
      Number(a.source === "directory") - Number(b.source === "directory") ||
      (a.exchange < b.exchange ? -1 : a.exchange > b.exchange ? 1 : 0),
  );
}

/** The listing for an exact exchange and symbol: securities first, else the directory (active or not). */
export async function findListingRow(db: D1Database, exchange: string, symbol: string): Promise<Listing | null> {
  return (await lookup(db, symbol, exchange))[0] ?? null;
}

// GET /api/listings/resolve/:symbol  (SYMBOL or EXCHANGE:SYMBOL)
listingsApp.get("/resolve/:symbol", async (c) => {
  const raw = c.req.param("symbol").trim();
  const colon = raw.indexOf(":");
  const exchange = colon >= 0 ? exchangeToMic(raw.slice(0, colon).trim()) : null;
  const symbol = (colon >= 0 ? raw.slice(colon + 1) : raw).trim().toUpperCase();
  if (symbol === "" || symbol.length > 20 || exchange === "") throw new ApiError("not_found", "No such listing.");
  const found = await lookup(c.env.DB, symbol, exchange);
  if (found.length === 0) throw new ApiError("not_found", "No such listing.");
  return c.json(found);
});

// GET /api/listings/:listingId  ("<MIC>:<SYMBOL>")
listingsApp.get("/:listingId", async (c) => {
  const parsed = parseListingId(c.req.param("listingId"));
  const found = parsed ? await findListingRow(c.env.DB, parsed.exchange, parsed.symbol) : null;
  if (!found) throw new ApiError("not_found", "No such listing.");
  return c.json(found);
});
