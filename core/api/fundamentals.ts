import { Hono } from "hono";
import { ApiError } from "../../worker/errors";
import type { AppEnv } from "../../worker/types";
import { loadFilings, loadFundamentals, emptyFilings, emptyFunds, US_MICS } from "../market/filings";
import { getBlobStore, getMarketDeps } from "../market/deps";
import { SecEdgar } from "../market/providers/sec";
import { findListingRow, parseListingId } from "./listings";

export const fundamentalsApp = new Hono<AppEnv>();

interface Target {
  listingId: string;
  cik: string | null;
  reason: "no_filer" | "not_us" | null;
}

async function resolveTarget(c: { env: { DB: D1Database }; req: { param(n: string): string } }): Promise<Target> {
  const parsed = parseListingId(c.req.param("listingId"));
  const listing = parsed ? await findListingRow(c.env.DB, parsed.exchange, parsed.symbol) : null;
  if (!listing) throw new ApiError("not_found", "No such listing.");
  if (!US_MICS.has(listing.exchange)) return { listingId: listing.listingId, cik: null, reason: "not_us" };
  const row = await c.env.DB.prepare("SELECT cik FROM security_directory WHERE symbol = ? AND exchange = ?")
    .bind(listing.symbol, listing.exchange)
    .first<{ cik: string | null }>();
  const cik = row?.cik && /^\d{10}$/.test(row.cik) ? row.cik : null;
  return { listingId: listing.listingId, cik, reason: cik ? null : "no_filer" };
}

const makeSec = (email: string): SecEdgar =>
  new SecEdgar({ fetch: getMarketDeps().fetch, userAgent: `Claudia Securities ${email}` });

// GET /api/fundamentals/:listingId/filings
fundamentalsApp.get("/:listingId/filings", async (c) => {
  const t = await resolveTarget(c);
  if (t.reason || !t.cik) return c.json(emptyFilings(t.listingId, t.cik, t.reason));
  const { body } = await loadFilings(makeSec(c.var.user.email), t.listingId, t.cik, getMarketDeps().now(), getBlobStore(c.env));
  return c.json(body);
});

// GET /api/fundamentals/:listingId
fundamentalsApp.get("/:listingId", async (c) => {
  const t = await resolveTarget(c);
  if (t.reason || !t.cik) return c.json(emptyFunds(t.listingId, t.cik, t.reason));
  const sec = makeSec(c.var.user.email);
  return c.json(await loadFundamentals(sec, getBlobStore(c.env), getMarketDeps().now(), t.listingId, t.cik));
});
