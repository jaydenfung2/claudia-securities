import { TwelveDataProvider } from "../../core/market/providers/twelvedata";
import { ProviderError, type MarketProvider, type ProviderFxRate, type ProviderQuote } from "../../core/market/providers/types";
import { CLOSED_FRESH_SECONDS, getStamped, isFresh, openFreshSeconds, putStamped, type Stamped } from "../../core/market/cache";
import { lastUsCloseBoundary } from "../../core/market/usClose";
import type { Bar, DailyPrice, FxRate, HistoryResponse, LogoResponse, NoQuoteReason, Quote, QuotesResponse } from "../api/market";
import { ApiError } from "../api/client";
import { getLocalData } from "../local/registry";
import type { LocalListing, LocalRoute } from "../local/types";
import { getPlatform } from "../platform";
import { BudgetExhausted, remainingCredits, secondsUntilMinuteRoom, spendCredits, usedToday } from "./budget";
import { deviceCache, marketConfig, now as clockNow } from "./deps";
import { platformFetch } from "./platformFetch";

const isLimit = (e: unknown): boolean => e instanceof BudgetExhausted || (e instanceof ProviderError && e.kind === "rate_limited");

/** The key is added by the native layer, so the provider gets a placeholder that platformFetch strips. */
const makeProvider = (): MarketProvider => new TwelveDataProvider({ apiKey: "native", fetch: platformFetch, now: clockNow });

async function hasKey(): Promise<boolean> {
  try {
    return (await getPlatform().externalStatus()).twelvedata;
  } catch {
    return false;
  }
}

/** "<MIC>:<SYMBOL>" into upper-case parts, or null when it is not that shape (as the server's parseListingId). */
export function parseListingId(id: string): { exchange: string; symbol: string } | null {
  const colon = id.indexOf(":");
  if (colon <= 0) return null;
  const exchange = id.slice(0, colon).trim().toUpperCase();
  const symbol = id.slice(colon + 1).trim().toUpperCase();
  if (exchange === "" || symbol === "" || symbol.length > 20) return null;
  return { exchange, symbol };
}

async function findListing(rawId: string): Promise<LocalListing | null> {
  const parsed = parseListingId(rawId);
  return parsed ? getLocalData().resolveListing(`${parsed.exchange}:${parsed.symbol}`) : null;
}

export function readStored<T>(text: string | null, ok: (v: Record<string, unknown>) => boolean): T | null {
  if (text === null) return null;
  try {
    const v = JSON.parse(text) as unknown;
    return typeof v === "object" && v !== null && ok(v as Record<string, unknown>) ? (v as T) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------- quotes

interface SecRow {
  /** The id as the caller sent it. Results are keyed by it. */
  security_id: string;
  /** The securityId behind it, for the manual price fallback. */
  price_id: string | null;
  symbol: string;
  exchange: string;
  currency: string;
}

const quoteJson = (q: ProviderQuote, stale: boolean): Quote => ({
  price: q.price,
  previousClose: q.previousClose,
  currency: q.currency,
  asOf: q.asOf,
  source: "twelvedata",
  marketOpen: q.marketOpen,
  stale,
  ...(q.detail ? { detail: q.detail } : {}),
});

async function quotes(query: URLSearchParams): Promise<QuotesResponse> {
  const ids = [...new Set((query.get("ids") ?? "").split(",").map((s) => s.trim()).filter((s) => s !== ""))];
  if (ids.length < 1 || ids.length > 100) throw new ApiError(400, "bad_request", "ids must list 1 to 100 security ids.");
  const rawBase = (query.get("base") ?? "GBP").trim();
  if (!/^[A-Za-z]{3}$/.test(rawBase)) throw new ApiError(400, "bad_request", "base is a 3-letter currency code.");
  const base = rawBase.toUpperCase();

  const cfg = marketConfig();
  const cache = deviceCache();
  const now = clockNow();
  const nowMs = now.getTime();
  const local = getLocalData();
  const keyed = await hasKey();
  const provider = keyed ? makeProvider() : null;

  const secs: SecRow[] = [];
  for (const id of ids) {
    const listing = id.includes(":") ? await findListing(id) : await local.resolveListing(id);
    if (listing) secs.push({ security_id: id, price_id: listing.securityId, symbol: listing.symbol, exchange: listing.exchange, currency: listing.currency });
  }
  const byId = new Map(secs.map((s) => [s.security_id, s]));

  const quotes: Record<string, Quote> = {};
  const missing: Record<string, NoQuoteReason> = {};
  const fallback = new Map<string, NoQuoteReason>();
  for (const id of ids) if (!byId.has(id)) missing[id] = "provider_error";

  const fx: Record<string, FxRate> = {};
  const fxNeeded: string[] = [];
  for (const ccy of new Set([base, ...secs.map((s) => s.currency)])) {
    if (ccy === base) fx[ccy] = { rate: "1", asOf: now.toISOString(), source: "fixed", stale: false };
    else if (ccy === "GBX" && base === "GBP") fx[ccy] = { rate: "0.01", asOf: now.toISOString(), source: "fixed", stale: false };
    else if (ccy !== "GBX") fxNeeded.push(ccy);
  }

  const quoteKey = (s: SecRow) => `quote:${s.exchange}:${s.symbol}:${s.currency}`;
  const priced = provider ? secs.filter((s) => cfg.pricedMics.has(s.exchange)) : [];
  const batchSize = priced.length + (provider ? fxNeeded.length : 0);
  const misses: { sec: SecRow; stale: Stamped<ProviderQuote> | null }[] = [];
  for (const sec of secs) {
    if (!cfg.pricedMics.has(sec.exchange)) fallback.set(sec.security_id, "not_covered");
    else if (!provider) fallback.set(sec.security_id, "no_key");
    else {
      const stamped = await getStamped<ProviderQuote>(cache, quoteKey(sec));
      if (stamped && isFresh(stamped, nowMs)) quotes[sec.security_id] = quoteJson(stamped.value, false);
      else misses.push({ sec, stale: stamped });
    }
  }

  const failed = new Map<string, NoQuoteReason>();
  if (provider && misses.length > 0) {
    const room = await remainingCredits(cfg, now, "quotes");
    const batch = misses.slice(0, room);
    for (const m of misses.slice(room)) failed.set(m.sec.security_id, "budget");
    if (batch.length > 0) {
      try {
        const results = await spendCredits(cfg, now, batch.length, async () => {
          const r = await provider.quotes(
            batch.map((m) => ({ key: m.sec.security_id, symbol: m.sec.symbol, mic: m.sec.exchange, currency: m.sec.currency })),
          );
          return { value: r.results, credits: r.credits };
        }, "quotes");
        for (const m of batch) {
          const r = results.get(m.sec.security_id);
          if (r && !(r instanceof ProviderError)) {
            quotes[m.sec.security_id] = quoteJson(r, false);
            const fresh = r.marketOpen === false ? CLOSED_FRESH_SECONDS : openFreshSeconds(batchSize, cfg.dailyLimit);
            await putStamped(cache, quoteKey(m.sec), r, fresh, nowMs);
          } else failed.set(m.sec.security_id, "provider_error");
        }
      } catch (e) {
        const reason: NoQuoteReason = isLimit(e) ? "budget" : "provider_error";
        for (const m of batch) failed.set(m.sec.security_id, reason);
      }
    }
    for (const m of misses) {
      const reason = failed.get(m.sec.security_id);
      if (quotes[m.sec.security_id] || !reason) continue;
      if (m.stale) quotes[m.sec.security_id] = quoteJson(m.stale.value, true);
      else fallback.set(m.sec.security_id, reason);
    }
  }

  // Latest manual close for everything still without a quote.
  for (const [id, reason] of fallback) {
    const sec = byId.get(id);
    const closes = sec?.price_id ? await local.manualCloses(sec.price_id) : [];
    const last = closes[closes.length - 1];
    if (last && sec) {
      quotes[id] = {
        price: last.close,
        previousClose: null,
        currency: sec.currency,
        asOf: `${last.date}T00:00:00Z`,
        source: "manual",
        marketOpen: null,
        stale: false,
      };
    } else missing[id] = reason;
  }

  // FX
  const fxKey = (ccy: string) => `fx:${ccy}:${base}`;
  const fxMisses: { ccy: string; stale: Stamped<ProviderFxRate> | null }[] = [];
  for (const ccy of fxNeeded) {
    if (!provider) continue;
    const stamped = await getStamped<ProviderFxRate>(cache, fxKey(ccy));
    if (stamped && isFresh(stamped, nowMs)) fx[ccy] = { ...stamped.value, source: "twelvedata", stale: false };
    else fxMisses.push({ ccy, stale: stamped });
  }
  if (provider && fxMisses.length > 0) {
    const room = await remainingCredits(cfg, now, "quotes");
    const batch = fxMisses.slice(0, room);
    const got = new Map<string, ProviderFxRate>();
    if (batch.length > 0) {
      try {
        const results = await spendCredits(cfg, now, batch.length, async () => {
          const r = await provider.fx(batch.map((m) => ({ key: m.ccy, from: m.ccy, to: base })));
          return { value: r.results, credits: r.credits };
        }, "quotes");
        for (const [ccy, r] of results) if (!(r instanceof ProviderError)) got.set(ccy, r);
      } catch {
        // Falls through to stale copies.
      }
    }
    for (const m of fxMisses) {
      const r = got.get(m.ccy);
      if (r) {
        fx[m.ccy] = { ...r, source: "twelvedata", stale: false };
        await putStamped(cache, fxKey(m.ccy), r, openFreshSeconds(batchSize, cfg.dailyLimit), nowMs);
      } else if (m.stale) fx[m.ccy] = { ...m.stale.value, source: "twelvedata", stale: true };
    }
  }

  return { base, quotes, missing, fx, budget: { usedToday: await usedToday(now), dailyLimit: cfg.dailyLimit, noKey: !keyed } };
}

// ---------------------------------------------------------------------- prices

async function prices(securityId: string, query: URLSearchParams): Promise<DailyPrice[]> {
  const raw = query.get("limit") ?? "";
  if (raw !== "" && (!/^\d+$/.test(raw) || Number(raw) < 1)) throw new ApiError(400, "bad_request", "limit must be a whole number from 1.");
  const limit = raw === "" ? 30 : Math.min(Number(raw), 365);
  const local = getLocalData();
  const listing = await local.resolveListing(securityId);
  if (!listing || listing.securityId === null) throw new ApiError(404, "not_found", "No such security.");
  const closes = await local.manualCloses(listing.securityId);
  return closes
    .slice()
    .reverse()
    .slice(0, limit)
    .map((r) => ({ date: r.date, close: r.close, source: "manual" }));
}

// ---------------------------------------------------------------------- history and logos

interface StoredHistory {
  fetchedAt: string;
  currency: string;
  bars: Bar[];
}

const FX_ID = /^FX:([A-Za-z]{3})([A-Za-z]{3})$/i;

/** Retry hint when the minute window is what blocks a 1-credit call, null when the daily cap does. */
function retryAfter(now: Date): number | null {
  const s = secondsUntilMinuteRoom(marketConfig(), now, 1);
  return s > 0 ? s : null;
}

async function history(rawListingId: string): Promise<HistoryResponse> {
  const rawId = rawListingId.trim();
  const cfg = marketConfig();
  const now = clockNow();
  const blobs = getLocalData().blobs;

  const fxMatch = FX_ID.exec(rawId);
  if (!fxMatch && !parseListingId(rawId)) throw new ApiError(404, "not_found", "No such listing.");
  const fx = fxMatch ? { from: (fxMatch[1] as string).toUpperCase(), to: (fxMatch[2] as string).toUpperCase() } : null;
  const listing = fx ? null : await findListing(rawId);
  if (!fx && !listing) throw new ApiError(404, "not_found", "No such listing.");

  const listingId = fx ? `FX:${fx.from}${fx.to}` : (listing?.listingId as string);
  const empty = (currency: string, reason: NoQuoteReason | null): HistoryResponse => ({
    listingId, currency, bars: [], source: "manual", fetchedAt: null, stale: false, reason, retryAfterSeconds: null,
  });

  // Not priced by the plan: manual closes.
  if (listing && !cfg.pricedMics.has(listing.exchange)) {
    const closes = listing.securityId ? await getLocalData().manualCloses(listing.securityId) : [];
    const bars: Bar[] = closes.flatMap((r) => {
      const close = Number(r.close);
      return Number.isFinite(close) ? [{ date: r.date, open: close, high: close, low: close, close, volume: null }] : [];
    });
    return { ...empty(listing.currency, bars.length > 0 ? null : "not_covered"), bars };
  }

  const key = fx ? `history/1day/FX/${fx.from}${fx.to}.json` : `history/1day/${listing?.exchange}/${listing?.symbol}.json`;
  const stored = readStored<StoredHistory>(await blobs.get(key), (v) => typeof v["fetchedAt"] === "string" && Array.isArray(v["bars"]));
  const currency = stored?.currency ?? fx?.to ?? (listing?.currency as string);
  const serve = (s: StoredHistory, stale: boolean, reason: NoQuoteReason | null, retry: number | null = null): HistoryResponse => ({
    listingId, currency: s.currency, bars: s.bars, source: "twelvedata", fetchedAt: s.fetchedAt, stale, reason, retryAfterSeconds: retry,
  });
  const fallback = (reason: NoQuoteReason, retry: number | null = null): HistoryResponse =>
    stored ? serve(stored, true, reason, retry) : { ...empty(currency, reason), source: "twelvedata", retryAfterSeconds: retry };

  if (stored && new Date(stored.fetchedAt).getTime() >= lastUsCloseBoundary(now).getTime()) return serve(stored, false, null);
  if (!(await hasKey())) return fallback("no_key");

  const provider = makeProvider();
  try {
    const value = await spendCredits(cfg, now, 1, async () => {
      if (fx) {
        if (!provider.fxHistory) throw new ProviderError("failed", "Not supported.");
        return provider.fxHistory(fx.from, fx.to);
      }
      if (!provider.dailyHistory || !listing) throw new ProviderError("failed", "Not supported.");
      return provider.dailyHistory({ symbol: listing.symbol, mic: listing.exchange, currency: listing.currency });
    });
    const fresh: StoredHistory = { fetchedAt: now.toISOString(), currency: value.currency, bars: value.bars };
    await blobs.put(key, JSON.stringify(fresh));
    return serve(fresh, false, null);
  } catch (e) {
    return isLimit(e) ? fallback("budget", retryAfter(now)) : fallback("provider_error");
  }
}

const LOGO_FRESH_MS = 30 * 24 * 3600 * 1000;

async function logo(rawListingId: string): Promise<LogoResponse> {
  const listing = await findListing(rawListingId);
  if (!listing) throw new ApiError(404, "not_found", "No such listing.");
  const cfg = marketConfig();
  const now = clockNow();
  const blobs = getLocalData().blobs;
  const key = `logo/${listing.exchange}/${listing.symbol}.json`;
  const stored = readStored<{ url: string | null; fetchedAt: string }>(
    await blobs.get(key),
    (v) => typeof v["fetchedAt"] === "string" && (typeof v["url"] === "string" || v["url"] === null),
  );
  if (stored && now.getTime() - new Date(stored.fetchedAt).getTime() < LOGO_FRESH_MS) return { url: stored.url };
  if (!(await hasKey()) || !cfg.pricedMics.has(listing.exchange)) return { url: stored?.url ?? null };
  const provider = makeProvider();
  try {
    const url = await spendCredits(cfg, now, 1, async () => {
      if (!provider.logo) throw new ProviderError("failed", "Not supported.");
      return provider.logo({ symbol: listing.symbol, mic: listing.exchange });
    });
    await blobs.put(key, JSON.stringify({ url, fetchedAt: now.toISOString() }));
    return { url };
  } catch {
    return { url: stored?.url ?? null };
  }
}

export const marketRoutes: LocalRoute[] = [
  { pattern: "/api/market/quotes", handler: async (req) => quotes(req.query) },
  { pattern: "/api/market/history/:listingId", handler: async (req) => history(req.params["listingId"] ?? "") },
  { pattern: "/api/market/logo/:listingId", handler: async (req) => logo(req.params["listingId"] ?? "") },
  { pattern: "/api/market/prices/:securityId", handler: async (req) => prices(req.params["securityId"] ?? "", req.query) },
];
