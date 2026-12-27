/**
 * Local answers for the server's shared-data GET routes. Same JSON, ordering, filters and error
 * codes as core/api/{portfolio,securities,listings,directory,users}.ts, read from IndexedDB.
 */
import { ApiError } from "../api/client";
import type { DirectoryHit } from "../api/directory";
import { listingIdOf, type Listing } from "../api/listings";
import type { SyncPortfolio, SyncSecurity, SyncUser } from "../api/sync";
import type { Position, Trade } from "../api/types";
import { dbGet, dbGetAll, dbGetAllByIndex, getStoreVersion } from "./db";
import { getDirectoryGeneration, type DirectoryRow } from "./directory";
import { exchangeToMic } from "./exchanges";
import { getLocalMe } from "./me";
import { ensureFirstSync, syncIfStale, SyncError, SYNC_THROTTLE_MS } from "./sync";
import type { LocalRequest, LocalRoute } from "./types";

type StoredTrade = Trade & { portfolioId: string };
type StoredPosition = Position & { portfolioId: string };

// ---------------------------------------------------------------- shared helpers

/** Waits for the first sync if the device never had one, then refreshes in the background. */
async function sharedData(): Promise<void> {
  try {
    await ensureFirstSync();
  } catch (e) {
    if (e instanceof SyncError) {
      throw new ApiError(e.status, e.status === 401 ? "signed_out" : e.status === 0 ? "network" : "error", e.message);
    }
    throw e;
  }
  void syncIfStale(SYNC_THROTTLE_MS);
}

/** Like sharedData but carries on with whatever is on the device when the first sync fails. */
async function sharedDataBestEffort(): Promise<void> {
  try {
    await ensureFirstSync();
  } catch {
    // Answer from what we have.
  }
  void syncIfStale(SYNC_THROTTLE_MS);
}

/** Parses ?limit=. Same rule as parseLimit in core/api/http.ts. */
export function parseLimit(raw: string | null, fallback: number, max: number): number {
  if (raw === null || raw === "") return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < 1) throw new ApiError(400, "bad_request", "limit must be a whole number from 1.");
  return Math.min(Number(raw), max);
}

export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** SQLite's default BINARY collation on text: compare by code unit. */
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const notFound = (message: string) => new ApiError(404, "not_found", message);

/** Sync rows carry portfolioId; the server's read routes do not repeat it per row. */
function withoutPortfolio<T extends { portfolioId: string }>(row: T): Omit<T, "portfolioId"> {
  const copy: Partial<T> = { ...row };
  delete copy.portfolioId;
  return copy as Omit<T, "portfolioId">;
}

async function requirePortfolio(id: string): Promise<SyncPortfolio> {
  const row = await dbGet<SyncPortfolio>("portfolios", id);
  if (!row) throw notFound("No such portfolio.");
  return row;
}

interface IndexedSecurities {
  all: SyncSecurity[];
  active: SyncSecurity[];
  bySymbol: Map<string, SyncSecurity[]>;
  idByPair: Map<string, string>;
}

let portfoliosCacheState: { storeVersion: number; data: Promise<SyncPortfolio[]> } | null = null;
let securitiesCacheState: { storeVersion: number; data: Promise<IndexedSecurities> } | null = null;
let usersCacheState: { storeVersion: number; data: Promise<SyncUser[]> } | null = null;

function portfoliosCache(): Promise<SyncPortfolio[]> {
  const storeVersion = getStoreVersion("portfolios");
  if (!portfoliosCacheState || portfoliosCacheState.storeVersion !== storeVersion) {
    const data = dbGetAll<SyncPortfolio>("portfolios").then((rows) => rows.sort((a, b) => cmp(a.name, b.name)));
    portfoliosCacheState = { storeVersion, data };
    data.catch(() => {
      if (portfoliosCacheState?.data === data) portfoliosCacheState = null;
    });
  }
  return portfoliosCacheState.data;
}

function securitiesIndex(): Promise<IndexedSecurities> {
  const storeVersion = getStoreVersion("securities");
  if (!securitiesCacheState || securitiesCacheState.storeVersion !== storeVersion) {
    const data = dbGetAll<SyncSecurity>("securities").then((rows) => {
      const all = rows.sort(bySymbolExchange);
      const active: SyncSecurity[] = [];
      const bySymbol = new Map<string, SyncSecurity[]>();
      const idByPair = new Map<string, string>();
      for (const s of all) {
        if (s.active) active.push(s);
        idByPair.set(`${s.exchange}:${s.symbol}`, s.securityId);
        const list = bySymbol.get(s.symbol);
        if (list) list.push(s);
        else bySymbol.set(s.symbol, [s]);
      }
      return { all, active, bySymbol, idByPair };
    });
    securitiesCacheState = { storeVersion, data };
    data.catch(() => {
      if (securitiesCacheState?.data === data) securitiesCacheState = null;
    });
  }
  return securitiesCacheState.data;
}

function usersCache(): Promise<SyncUser[]> {
  const storeVersion = getStoreVersion("users");
  if (!usersCacheState || usersCacheState.storeVersion !== storeVersion) {
    const lower = (s: string) => s.toLowerCase();
    const data = dbGetAll<SyncUser>("users").then((rows) =>
      rows.sort((a, b) => Number(b.active) - Number(a.active) || cmp(lower(a.username), lower(b.username))),
    );
    usersCacheState = { storeVersion, data };
    data.catch(() => {
      if (usersCacheState?.data === data) usersCacheState = null;
    });
  }
  return usersCacheState.data;
}

// ---------------------------------------------------------------- portfolio

async function listPortfolios(): Promise<unknown> {
  await sharedData();
  return [...(await portfoliosCache())];
}

async function listPositions(req: LocalRequest): Promise<unknown> {
  await sharedData();
  const id = req.params["id"] as string;
  await requirePortfolio(id);
  const all = req.query.get("all") === "1";
  const rows = (await dbGetAllByIndex<StoredPosition>("positions", "byPortfolio", id)).filter((p) => all || p.quantity !== "0");
  rows.sort((a, b) => cmp(a.symbol, b.symbol) || cmp(a.exchange, b.exchange));
  return rows.map(withoutPortfolio);
}

async function listTrades(req: LocalRequest): Promise<unknown> {
  await sharedData();
  const id = req.params["id"] as string;
  await requirePortfolio(id);
  const q = req.query;
  const limit = parseLimit(q.get("limit"), 50, 200);
  const before = q.get("before");
  const securityId = q.get("securityId");
  const date = q.get("date");
  const status = q.get("status");
  if (date !== null && date !== "" && !isIsoDate(date)) throw new ApiError(400, "bad_request", "date must be YYYY-MM-DD.");
  if (status !== null && status !== "" && !["proposed", "booked", "rejected", "cancelled", "amended"].includes(status)) {
    throw new ApiError(400, "bad_request", "status must be proposed, booked, rejected, cancelled or amended.");
  }
  const mine = await dbGetAllByIndex<StoredTrade>("trades", "byPortfolio", id);
  let ref: StoredTrade | undefined;
  if (before) {
    ref = mine.find((t) => t.tradeId === before);
    if (!ref) throw new ApiError(400, "bad_request", "before is not a trade in this portfolio.");
  }
  const order = (a: StoredTrade, b: StoredTrade): number =>
    cmp(b.tradeDate, a.tradeDate) || cmp(b.createdAt, a.createdAt) || cmp(b.tradeId, a.tradeId);
  const rows = mine
    .filter((t) => (!securityId || t.securityId === securityId) && (!date || t.tradeDate === date) && (!status || t.status === status))
    .filter((t) => !ref || order(ref, t) < 0)
    .sort(order)
    .slice(0, limit);
  return rows.map(withoutPortfolio);
}

// ---------------------------------------------------------------- text search (stand-in for FTS5)

/** Letters and digits only, like ftsQuery in core/api/securities.ts. */
export function searchTokens(q: string): string[] {
  return (q.match(/[\p{L}\p{N}]+/gu) ?? []).map(fold);
}

/** Case and accent folding, as FTS5's unicode61 tokenizer does. */
const fold = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Every query token must be a prefix of some word. Returns the number of words in the text, or null when no match. */
function ftsMatch(tokens: readonly string[], words: readonly string[]): number | null {
  for (const t of tokens) if (!words.some((w) => w.startsWith(t))) return null;
  return words.length;
}

const wordsOf = (text: string): string[] => searchTokens(text);

// ---------------------------------------------------------------- securities

interface SecuritySummary {
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  assetClass: string;
  currency: string;
}

const summary = (r: SyncSecurity): SecuritySummary => ({
  securityId: r.securityId,
  symbol: r.symbol,
  exchange: r.exchange,
  name: r.name,
  assetClass: r.assetClass,
  currency: r.currency,
});

const detail = (r: SyncSecurity): SyncSecurity => r;

const bySymbolExchange = (a: { symbol: string; exchange: string }, b: { symbol: string; exchange: string }): number =>
  cmp(a.symbol, b.symbol) || cmp(a.exchange, b.exchange);

async function listSecurities(req: LocalRequest): Promise<unknown> {
  await sharedData();
  const limit = parseLimit(req.query.get("limit"), 200, 1000);
  const rawOffset = req.query.get("offset");
  if (rawOffset !== null && rawOffset !== "" && !/^\d+$/.test(rawOffset)) {
    throw new ApiError(400, "bad_request", "offset must be a whole number from 0.");
  }
  const offset = rawOffset ? Number(rawOffset) : 0;
  const includeInactive = req.query.get("includeInactive") === "1";
  const { all, active } = await securitiesIndex();
  return (includeInactive ? all : active).slice(offset, offset + limit).map(detail);
}

async function searchSecurities(req: LocalRequest): Promise<unknown> {
  await sharedData();
  const q = (req.query.get("q") ?? "").trim();
  const limit = parseLimit(req.query.get("limit"), 10, 25);
  if (q === "") return [];
  const upper = q.toUpperCase();
  const { active } = await securitiesIndex();
  const rows = active
    .filter((s) => s.symbol.startsWith(upper))
    .sort((a, b) => Number(b.symbol === upper) - Number(a.symbol === upper) || a.symbol.length - b.symbol.length || bySymbolExchange(a, b))
    .slice(0, limit);
  const tokens = searchTokens(q);
  if (tokens.length > 0 && rows.length < limit) {
    const seen = new Set(rows.map((r) => r.securityId));
    const ranked: { row: SyncSecurity; rank: number }[] = [];
    for (const s of active) {
      if (seen.has(s.securityId)) continue;
      const rank = ftsMatch(tokens, [...wordsOf(s.symbol), ...wordsOf(s.name), ...(s.isin ? wordsOf(s.isin) : [])]);
      if (rank !== null) ranked.push({ row: s, rank });
    }
    ranked.sort((a, b) => a.rank - b.rank || bySymbolExchange(a.row, b.row));
    for (const { row } of ranked) {
      if (rows.length >= limit) break;
      rows.push(row);
    }
  }
  return rows.map(summary);
}

/** SYMBOL or EXCHANGE:SYMBOL into upper-case parts. exchange is null when none was given, "" when it was blank. */
function splitSymbol(rawIn: string): { symbol: string; exchange: string | null } {
  const raw = rawIn.trim();
  const colon = raw.indexOf(":");
  const exchange = colon >= 0 ? exchangeToMic(raw.slice(0, colon).trim()) : null;
  const symbol = (colon >= 0 ? raw.slice(colon + 1) : raw).trim().toUpperCase();
  return { symbol, exchange };
}

async function resolveSecurity(req: LocalRequest): Promise<unknown> {
  await sharedData();
  const { symbol, exchange } = splitSymbol(req.params["symbol"] as string);
  if (symbol === "" || symbol.length > 20 || exchange === "") throw notFound("No such security.");
  const rows = ((await securitiesIndex()).bySymbol.get(symbol) ?? [])
    .filter((s) => exchange === null || s.exchange === exchange)
    .slice()
    .sort((a, b) => Number(b.active) - Number(a.active) || cmp(a.exchange, b.exchange));
  if (rows.length === 0) throw notFound("No such security.");
  return rows.map(detail);
}

// ---------------------------------------------------------------- listings

const toListing = (r: { securityId: string | null; symbol: string; exchange: string; name: string; assetClass: string; currency: string; active: boolean }, source: Listing["source"]): Listing => ({
  listingId: listingIdOf(r.exchange, r.symbol),
  symbol: r.symbol,
  exchange: r.exchange,
  name: r.name,
  assetClass: r.assetClass,
  currency: r.currency,
  securityId: r.securityId,
  active: r.active,
  source,
});

/** Matching listings for a symbol (any exchange when `exchange` is null): securities first, directory rows only for pairs not in securities. */
async function lookupListings(symbol: string, exchange: string | null): Promise<Listing[]> {
  const [secIdx, dirs] = await Promise.all([
    securitiesIndex(),
    exchange !== null
      ? dbGet<DirectoryRow>("directory", `${exchange}:${symbol}`).then((d) => (d ? [d] : []))
      : directoryIndex().then((idx) => idx.allBySymbol.get(symbol) ?? []),
  ]);
  const secs = secIdx.bySymbol.get(symbol) ?? [];
  const out = secs
    .filter((r) => exchange === null || r.exchange === exchange)
    .map((r) => toListing(r, "securities"));
  const seen = new Set(out.map((l) => l.listingId));
  for (const r of dirs) {
    const l = toListing({ ...r, securityId: null }, "directory");
    if (!seen.has(l.listingId)) out.push(l);
  }
  return out.sort(
    (a, b) =>
      Number(b.active) - Number(a.active) ||
      Number(a.source === "directory") - Number(b.source === "directory") ||
      cmp(a.exchange, b.exchange),
  );
}

/** "<MIC>:<SYMBOL>" into upper-case parts, or null when it is not that shape. */
export function parseListingId(id: string): { exchange: string; symbol: string } | null {
  const colon = id.indexOf(":");
  if (colon <= 0) return null;
  const exchange = id.slice(0, colon).trim().toUpperCase();
  const symbol = id.slice(colon + 1).trim().toUpperCase();
  if (exchange === "" || symbol === "" || symbol.length > 20) return null;
  return { exchange, symbol };
}

async function resolveListing(req: LocalRequest): Promise<unknown> {
  await sharedDataBestEffort();
  const { symbol, exchange } = splitSymbol(req.params["symbol"] as string);
  if (symbol === "" || symbol.length > 20 || exchange === "") throw notFound("No such listing.");
  const found = await lookupListings(symbol, exchange);
  if (found.length === 0) throw notFound("No such listing.");
  return found;
}

async function getListing(req: LocalRequest): Promise<unknown> {
  await sharedDataBestEffort();
  const parsed = parseListingId(req.params["listingId"] as string);
  const found = parsed ? ((await lookupListings(parsed.symbol, parsed.exchange))[0] ?? null) : null;
  if (!found) throw notFound("No such listing.");
  return found;
}

// ---------------------------------------------------------------- directory

interface IndexedDirectory {
  rows: DirectoryRow[];
  words: string[][];
  allBySymbol: Map<string, DirectoryRow[]>;
}

let dirCache: { generation: number; storeVersion: number; data: Promise<IndexedDirectory> } | null = null;

function directoryIndex(): Promise<IndexedDirectory> {
  const generation = getDirectoryGeneration();
  const storeVersion = getStoreVersion("directory");
  if (!dirCache || dirCache.generation !== generation || dirCache.storeVersion !== storeVersion) {
    const data = dbGetAll<DirectoryRow>("directory").then((all) => {
      const rows = all.filter((r) => r.active);
      const allBySymbol = new Map<string, DirectoryRow[]>();
      for (const r of all) {
        const list = allBySymbol.get(r.symbol);
        if (list) list.push(r);
        else allBySymbol.set(r.symbol, [r]);
      }
      return { rows, words: rows.map((r) => [...wordsOf(r.symbol), ...wordsOf(r.name)]), allBySymbol };
    });
    dirCache = { generation, storeVersion, data };
    data.catch(() => {
      if (dirCache?.data === data) dirCache = null;
    });
  }
  return dirCache.data;
}

/** Drops the cached search index (after a wipe or a rebuild done elsewhere). */
export function resetDirectoryCache(): void {
  dirCache = null;
  portfoliosCacheState = null;
  securitiesCacheState = null;
  usersCacheState = null;
}

async function searchDirectory(req: LocalRequest): Promise<unknown> {
  // The directory is never waited for on a sync: answer from whatever is on the device.
  void syncIfStale(SYNC_THROTTLE_MS);
  const q = (req.query.get("q") ?? "").trim();
  const limit = parseLimit(req.query.get("limit"), 10, 25);
  if (q === "") return [] satisfies DirectoryHit[];
  const { rows: all, words } = await directoryIndex();
  const upper = q.toUpperCase();
  const rows = all
    .filter((r) => r.symbol.startsWith(upper))
    .sort((a, b) => Number(b.symbol === upper) - Number(a.symbol === upper) || a.symbol.length - b.symbol.length || bySymbolExchange(a, b))
    .slice(0, limit);
  const tokens = searchTokens(q);
  if (tokens.length > 0 && rows.length < limit) {
    const seen = new Set(rows.map((r) => r.directoryId));
    const ranked: { row: DirectoryRow; rank: number }[] = [];
    for (let i = 0; i < all.length; i++) {
      const row = all[i] as DirectoryRow;
      if (seen.has(row.directoryId)) continue;
      const rank = ftsMatch(tokens, words[i] as string[]);
      if (rank !== null) ranked.push({ row, rank });
    }
    ranked.sort((a, b) => a.rank - b.rank || bySymbolExchange(a.row, b.row));
    for (const { row } of ranked) {
      if (rows.length >= limit) break;
      rows.push(row);
    }
  }
  const secId = (await securitiesIndex()).idByPair;
  return rows.map(
    (r): DirectoryHit => ({
      directoryId: r.directoryId,
      symbol: r.symbol,
      exchange: r.exchange,
      name: r.name,
      assetClass: r.assetClass,
      currency: r.currency,
      securityId: secId.get(`${r.exchange}:${r.symbol}`) ?? null,
    }),
  );
}

// ---------------------------------------------------------------- users

async function listUsers(): Promise<unknown> {
  const me = getLocalMe();
  if (me && me.role !== "admin") throw new ApiError(403, "forbidden", "Your role cannot do this. Needs admin.");
  await sharedData();
  const users = [...(await usersCache())];
  return { users };
}

export const localRoutes: LocalRoute[] = [
  { pattern: "/api/portfolio", handler: listPortfolios },
  { pattern: "/api/portfolio/:id/positions", handler: listPositions },
  { pattern: "/api/portfolio/:id/trades", handler: listTrades },
  { pattern: "/api/securities", handler: listSecurities },
  { pattern: "/api/securities/search", handler: searchSecurities },
  { pattern: "/api/securities/resolve/:symbol", handler: resolveSecurity },
  { pattern: "/api/listings/resolve/:symbol", handler: resolveListing },
  { pattern: "/api/listings/:listingId", handler: getListing },
  { pattern: "/api/directory/search", handler: searchDirectory },
  { pattern: "/api/users", handler: listUsers },
];
