import { TwelveDataProvider } from "../../core/market/providers/twelvedata";
import { fetchYahooFx, fetchYahooHistory, fetchYahooQuote, toYahooSymbol } from "../../core/market/providers/yahoo";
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

const quoteJson = (q: ProviderQuote, stale: boolean, source: "twelvedata" | "yahoo" = "twelvedata"): Quote => ({
  price: q.price,
  previousClose: q.previousClose,
  currency: q.currency,
  asOf: q.asOf,
  source,
  marketOpen: q.marketOpen,
  stale,
  ...(q.detail ? { detail: q.detail } : {}),
});

async function quotes(query: URLSearchParams): Promise<QuotesResponse> {
  const refresh = query.get("refresh") === "1";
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

  const resolved = await Promise.all(
    ids.map(async (id) => ({
      id,
      listing: id.includes(":") ? await findListing(id) : await local.resolveListing(id),
    })),
  );
  const secs: SecRow[] = [];
  for (const { id, listing } of resolved) {
    if (listing) secs.push({ security_id: id, price_id: listing.securityId, symbol: listing.symbol, exchange: listing.exchange, currency: listing.currency });
    // FX tickets need a reference rate before the first cash holding has been created.
    else if (/^CASH:[A-Z]{3}$/.test(id)) secs.push({ security_id: id, price_id: null, symbol: id.slice(5), exchange: "CASH", currency: base });
  }
  const byId = new Map(secs.map((s) => [s.security_id, s]));

  const quotes: Record<string, Quote> = {};
  const missing: Record<string, NoQuoteReason> = {};
  const fallback = new Map<string, NoQuoteReason>();
  const cashSecs: SecRow[] = [];
  for (const id of ids) if (!byId.has(id)) missing[id] = "provider_error";

  const fx: Record<string, FxRate> = {};
  const fxNeededSet = new Set<string>();
  for (const s of secs) {
    if (s.exchange === "CASH") {
      cashSecs.push(s);
      const cashCcy = s.symbol.toUpperCase();
      if (cashCcy !== base && cashCcy !== "GBX") fxNeededSet.add(cashCcy);
    } else if (s.currency !== base && s.currency !== "GBX") {
      fxNeededSet.add(s.currency);
    }
  }
  for (const ccy of new Set([base, ...secs.map((s) => s.currency)])) {
    if (ccy === base) fx[ccy] = { rate: "1", asOf: now.toISOString(), source: "fixed", stale: false };
    else if (ccy === "GBX" && base === "GBP") fx[ccy] = { rate: "0.01", asOf: now.toISOString(), source: "fixed", stale: false };
  }
  const fxNeeded = [...fxNeededSet];

  const nonCashSecs = secs.filter((s) => s.exchange !== "CASH");
  const quoteKey = (s: SecRow) => `quote:${s.exchange}:${s.symbol}:${s.currency}`;
  const yahooQuoteKey = (s: SecRow) => `yahoo:quote:${s.exchange}:${s.symbol}:${s.currency}`;
  const priced = provider ? nonCashSecs.filter((s) => cfg.pricedMics.has(s.exchange)) : [];
  const batchSize = priced.length + (provider ? fxNeeded.length : 0);
  const misses: { sec: SecRow; stale: Stamped<ProviderQuote> | null }[] = [];
  const tdLookupSecs: SecRow[] = [];
  for (const sec of nonCashSecs) {
    if (!cfg.pricedMics.has(sec.exchange)) fallback.set(sec.security_id, "not_covered");
    else if (!provider) fallback.set(sec.security_id, "no_key");
    else tdLookupSecs.push(sec);
  }
  const tdStamps = await Promise.all(tdLookupSecs.map((sec) => getStamped<ProviderQuote>(cache, quoteKey(sec))));
  tdLookupSecs.forEach((sec, idx) => {
    const stamped = tdStamps[idx] ?? null;
    if (!refresh && stamped && isFresh(stamped, nowMs)) quotes[sec.security_id] = quoteJson(stamped.value, false, "twelvedata");
    else misses.push({ sec, stale: stamped });
  });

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
        const cacheWrites: Promise<void>[] = [];
        for (const m of batch) {
          const r = results.get(m.sec.security_id);
          if (r && !(r instanceof ProviderError)) {
            quotes[m.sec.security_id] = quoteJson(r, false, "twelvedata");
            const fresh = r.marketOpen === false ? CLOSED_FRESH_SECONDS : openFreshSeconds(batchSize, cfg.dailyLimit);
            cacheWrites.push(putStamped(cache, quoteKey(m.sec), r, fresh, nowMs));
          } else failed.set(m.sec.security_id, "provider_error");
        }
        await Promise.all(cacheWrites);
      } catch (e) {
        const reason: NoQuoteReason = isLimit(e) ? "budget" : "provider_error";
        for (const m of batch) failed.set(m.sec.security_id, reason);
      }
    }
    for (const m of misses) {
      const reason = failed.get(m.sec.security_id);
      if (quotes[m.sec.security_id] || !reason) continue;
      if (m.stale) quotes[m.sec.security_id] = quoteJson(m.stale.value, true, "twelvedata");
      else fallback.set(m.sec.security_id, reason);
    }
  }

  // Automatic Yahoo Finance fallback for non-US listings, missing Twelve Data key, or failed/budget quotes.
  const yahooFreshSec = Math.max(120, Math.min(CLOSED_FRESH_SECONDS, 5 * 60));
  await Promise.all(
    [...fallback.entries()].map(async ([id, reason]) => {
      const sec = byId.get(id);
      if (!sec) return;
      const yKey = yahooQuoteKey(sec);
      const stamped = await getStamped<ProviderQuote>(cache, yKey);
      if (!refresh && stamped && isFresh(stamped, nowMs)) {
        quotes[id] = quoteJson(stamped.value, false, "yahoo");
        fallback.delete(id);
        return;
      }
      const fetched = await fetchYahooQuote(sec.symbol, sec.exchange, sec.currency, platformFetch, nowMs);
      if (fetched) {
        quotes[id] = quoteJson(fetched, false, "yahoo");
        const fresh = fetched.marketOpen === false ? CLOSED_FRESH_SECONDS : yahooFreshSec;
        await putStamped(cache, yKey, fetched, fresh, nowMs);
        fallback.delete(id);
        return;
      }
      if (stamped) {
        quotes[id] = quoteJson(stamped.value, true, "yahoo");
        fallback.delete(id);
      } else {
        // Keep original reason for manual-close fallback below.
        fallback.set(id, reason);
      }
    }),
  );

  // Latest manual close for everything still without a quote.
  await Promise.all(
    [...fallback.entries()].map(async ([id, reason]) => {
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
    }),
  );

  // FX (Twelve Data first when keyed, then Yahoo Finance fallback).
  const fxKey = (ccy: string) => `fx:${ccy}:${base}`;
  const yahooFxKey = (ccy: string) => `yahoo:fx:${ccy}:${base}`;
  const fxMisses: { ccy: string; stale: Stamped<ProviderFxRate> | null }[] = [];
  if (provider && fxNeeded.length > 0) {
    const fxStamps = await Promise.all(fxNeeded.map((ccy) => getStamped<ProviderFxRate>(cache, fxKey(ccy))));
    fxNeeded.forEach((ccy, idx) => {
      const stamped = fxStamps[idx] ?? null;
      if (!refresh && stamped && isFresh(stamped, nowMs)) fx[ccy] = { ...stamped.value, source: "twelvedata", stale: false };
      else fxMisses.push({ ccy, stale: stamped });
    });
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
        // Falls through to stale copies / Yahoo fallback.
      }
    }
    const fxWrites: Promise<void>[] = [];
    for (const m of fxMisses) {
      const r = got.get(m.ccy);
      if (r) {
        fx[m.ccy] = { ...r, source: "twelvedata", stale: false };
        fxWrites.push(putStamped(cache, fxKey(m.ccy), r, openFreshSeconds(batchSize, cfg.dailyLimit), nowMs));
      } else if (m.stale) fx[m.ccy] = { ...m.stale.value, source: "twelvedata", stale: true };
    }
    await Promise.all(fxWrites);
  }

  // Yahoo FX fallback for any still-missing currencies (including no Twelve Data key).
  const fxYahooNeeded = fxNeeded.filter((ccy) => !fx[ccy]);
  await Promise.all(
    fxYahooNeeded.map(async (ccy) => {
      const yKey = yahooFxKey(ccy);
      const stamped = await getStamped<ProviderFxRate>(cache, yKey);
      if (!refresh && stamped && isFresh(stamped, nowMs)) {
        fx[ccy] = { ...stamped.value, source: "yahoo", stale: false };
        return;
      }
      const fetched = await fetchYahooFx(ccy, base, platformFetch, nowMs);
      if (fetched) {
        fx[ccy] = { ...fetched, source: "yahoo", stale: false };
        await putStamped(cache, yKey, fetched, yahooFreshSec, nowMs);
      } else if (stamped) {
        fx[ccy] = { ...stamped.value, source: "yahoo", stale: true };
      }
    }),
  );

  // Synthesize CASH:<CCY> quotes directly from FX rate into base currency.
  for (const sec of cashSecs) {
    const cashCcy = sec.symbol.toUpperCase();
    const rate = fx[cashCcy];
    if (rate) {
      quotes[sec.security_id] = {
        price: rate.rate,
        previousClose: null,
        currency: base,
        asOf: rate.asOf,
        source: rate.source === "fixed" ? "manual" : rate.source,
        marketOpen: true,
        stale: rate.stale,
      };
    } else {
      const closes = sec.price_id ? await local.manualCloses(sec.price_id) : [];
      const last = closes[closes.length - 1];
      if (last) {
        quotes[sec.security_id] = {
          price: last.close,
          previousClose: null,
          currency: base,
          asOf: `${last.date}T00:00:00Z`,
          source: "manual",
          marketOpen: null,
          stale: false,
        };
      } else {
        missing[sec.security_id] = keyed ? "provider_error" : "no_key";
      }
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
  source?: "twelvedata" | "yahoo";
}

const FX_ID = /^FX:([A-Za-z]{3})([A-Za-z]{3})$/i;

/** Retry hint when the minute window is what blocks a 1-credit call, null when the daily cap does. */
function retryAfter(now: Date): number | null {
  const s = secondsUntilMinuteRoom(marketConfig(), now, 1);
  return s > 0 ? s : null;
}

const inflightHistory = new Map<string, Promise<HistoryResponse>>();

/** Coalesces concurrent history requests for the same listing or FX pair. */
function history(rawListingId: string, query?: URLSearchParams): Promise<HistoryResponse> {
  const refresh = query?.get("refresh") === "1";
  const inflightKey = `${rawListingId.trim().toUpperCase()}|${refresh ? "1" : "0"}`;
  const existing = inflightHistory.get(inflightKey);
  if (existing) return existing;
  const p = fetchHistory(rawListingId, refresh).finally(() => {
    if (inflightHistory.get(inflightKey) === p) inflightHistory.delete(inflightKey);
  });
  inflightHistory.set(inflightKey, p);
  return p;
}

async function fetchHistory(rawListingId: string, refresh = false): Promise<HistoryResponse> {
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

  const yahooKey = fx ? `history/yahoo/FX/${fx.from}${fx.to}.json` : `history/yahoo/${listing?.exchange}/${listing?.symbol}.json`;
  const yahooSym = fx ? `${fx.from}${fx.to}=X` : toYahooSymbol(listing?.symbol ?? "", listing?.exchange ?? "");
  const tryYahooHistory = async (fallbackCurrency: string): Promise<HistoryResponse | null> => {
    const storedY = readStored<StoredHistory>(await blobs.get(yahooKey), (v) => typeof v["fetchedAt"] === "string" && Array.isArray(v["bars"]));
    if (!refresh && storedY && new Date(storedY.fetchedAt).getTime() >= lastUsCloseBoundary(now).getTime()) {
      return { listingId, currency: storedY.currency, bars: storedY.bars, source: "yahoo", fetchedAt: storedY.fetchedAt, stale: false, reason: null, retryAfterSeconds: null };
    }
    const fetched = await fetchYahooHistory(yahooSym, fallbackCurrency, platformFetch);
    if (fetched && fetched.bars.length > 0) {
      const fresh: StoredHistory = { fetchedAt: now.toISOString(), currency: fetched.currency, bars: fetched.bars, source: "yahoo" };
      await blobs.put(yahooKey, JSON.stringify(fresh));
      return { listingId, currency: fresh.currency, bars: fresh.bars, source: "yahoo", fetchedAt: fresh.fetchedAt, stale: false, reason: null, retryAfterSeconds: null };
    }
    if (storedY && storedY.bars.length > 0) {
      return { listingId, currency: storedY.currency, bars: storedY.bars, source: "yahoo", fetchedAt: storedY.fetchedAt, stale: true, reason: "provider_error", retryAfterSeconds: null };
    }
    return null;
  };

  // Not priced by Twelve Data plan: try Yahoo Finance first, then manual closes.
  if (listing && !cfg.pricedMics.has(listing.exchange)) {
    const yHist = await tryYahooHistory(listing.currency);
    if (yHist) return yHist;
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
    listingId, currency: s.currency, bars: s.bars, source: s.source ?? "twelvedata", fetchedAt: s.fetchedAt, stale, reason, retryAfterSeconds: retry,
  });
  const fallback = async (reason: NoQuoteReason, retry: number | null = null): Promise<HistoryResponse> => {
    if (stored) return serve(stored, true, reason, retry);
    const yHist = await tryYahooHistory(currency);
    if (yHist) return yHist;
    return { ...empty(currency, reason), source: "twelvedata", retryAfterSeconds: retry };
  };

  if (!refresh && stored && new Date(stored.fetchedAt).getTime() >= lastUsCloseBoundary(now).getTime()) return serve(stored, false, null);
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
    const fresh: StoredHistory = { fetchedAt: now.toISOString(), currency: value.currency, bars: value.bars, source: "twelvedata" };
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
  { pattern: "/api/market/history/:listingId", handler: async (req) => history(req.params["listingId"] ?? "", req.query) },
  { pattern: "/api/market/logo/:listingId", handler: async (req) => logo(req.params["listingId"] ?? "") },
  { pattern: "/api/market/prices/:securityId", handler: async (req) => prices(req.params["securityId"] ?? "", req.query) },
];
