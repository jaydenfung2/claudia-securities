import { Hono } from "hono";
import { z } from "zod";
import type { DailyPrice, FxRate, NoQuoteReason, Quote, QuotesResponse, SymbolMatch } from "../../shared/api/market";
import { formatDecimal, parseDecimal, sign } from "../../shared/decimal";
import { requireRole } from "../../worker/auth/middleware";
import { writeWithAudit } from "../../worker/db/audit";
import { ApiError } from "../../worker/errors";
import type { AppEnv } from "../../worker/types";
import { BudgetExhausted, remainingCredits, spendCredits, usedToday } from "../market/budget";
import {
  CLOSED_FRESH_SECONDS,
  SEARCH_FRESH_SECONDS,
  getStamped,
  isFresh,
  openFreshSeconds,
  putStamped,
  type Stamped,
} from "../market/cache";
import { getMarketDeps, marketConfig, type MarketConfig } from "../market/deps";
import {
  ProviderError,
  type MarketProvider,
  type ProviderFxRate,
  type ProviderMatch,
  type ProviderQuote,
} from "../market/providers/types";
import { TwelveDataProvider } from "../market/providers/twelvedata";
import { parseBody, parseLimit } from "./http";
import { isIsoDate, ukToday } from "./trades";

export const marketApp = new Hono<AppEnv>();

const NO_KEY_MESSAGE = "Twelve Data key not set. Add TWELVE_DATA_API_KEY to .dev.vars.";
const LIMIT_MESSAGE = "Price provider limit reached. Try again in a minute.";
const PROVIDER_MESSAGE = "Price provider failed. Try again shortly.";

function makeProvider(cfg: MarketConfig & { apiKey: string }): MarketProvider {
  const deps = getMarketDeps();
  return new TwelveDataProvider({ apiKey: cfg.apiKey, fetch: deps.fetch, pricedMics: cfg.pricedMics, now: deps.now });
}

const isLimit = (e: unknown): boolean => e instanceof BudgetExhausted || (e instanceof ProviderError && e.kind === "rate_limited");

// ---------------------------------------------------------------------- search

// GET /api/market/search?q=
marketApp.get("/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  if (q.length < 2 || q.length > 40) throw new ApiError("bad_request", "q must be 2 to 40 characters.");
  const cfg = marketConfig(c.env);
  if (!cfg.apiKey) throw new ApiError("unavailable", NO_KEY_MESSAGE);
  const provider = makeProvider({ ...cfg, apiKey: cfg.apiKey });
  const { cache, now: clock } = getMarketDeps();
  const now = clock();
  const key = `search:${q.toLowerCase()}`;

  const stamped = await getStamped<ProviderMatch[]>(cache, key);
  let matches: ProviderMatch[];
  if (stamped && isFresh(stamped, now.getTime())) {
    matches = stamped.value;
  } else {
    try {
      matches = await spendCredits(c.env.DB, cfg, now, 1, async () => {
        const r = await provider.search(q);
        return { value: r.matches, credits: r.credits };
      });
      await putStamped(cache, key, matches, SEARCH_FRESH_SECONDS, now.getTime());
    } catch (e) {
      if (stamped) matches = stamped.value;
      else if (isLimit(e)) throw new ApiError("rate_limited", LIMIT_MESSAGE);
      else throw new ApiError("bad_gateway", PROVIDER_MESSAGE);
    }
  }

  const existing = new Map<string, string>();
  if (matches.length > 0) {
    const where = matches.map(() => "(symbol = ? AND exchange = ?)").join(" OR ");
    const { results } = await c.env.DB
      .prepare(`SELECT security_id, symbol, exchange FROM securities WHERE ${where}`)
      .bind(...matches.flatMap((m) => [m.symbol, m.exchange]))
      .all<{ security_id: string; symbol: string; exchange: string }>();
    for (const r of results) existing.set(`${r.symbol}|${r.exchange}`, r.security_id);
  }
  return c.json(
    matches.map((m): SymbolMatch => ({ ...m, existingSecurityId: existing.get(`${m.symbol}|${m.exchange}`) ?? null })),
  );
});

// ---------------------------------------------------------------------- quotes

interface SecRow {
  security_id: string;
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
});

const placeholders = (n: number): string => Array.from({ length: n }, () => "?").join(",");

// GET /api/market/quotes?ids=a,b&base=GBP
marketApp.get("/quotes", async (c) => {
  const ids = [...new Set((c.req.query("ids") ?? "").split(",").map((s) => s.trim()).filter((s) => s !== ""))];
  if (ids.length < 1 || ids.length > 100) throw new ApiError("bad_request", "ids must list 1 to 100 security ids.");
  const rawBase = (c.req.query("base") ?? "GBP").trim();
  if (!/^[A-Za-z]{3}$/.test(rawBase)) throw new ApiError("bad_request", "base is a 3-letter currency code.");
  const base = rawBase.toUpperCase();

  const db = c.env.DB;
  const cfg = marketConfig(c.env);
  const { cache, now: clock } = getMarketDeps();
  const now = clock();
  const nowMs = now.getTime();
  const provider = cfg.apiKey ? makeProvider({ ...cfg, apiKey: cfg.apiKey }) : null;

  const { results: secs } = await db
    .prepare(`SELECT security_id, symbol, exchange, currency FROM securities WHERE security_id IN (${placeholders(ids.length)})`)
    .bind(...ids)
    .all<SecRow>();
  const byId = new Map(secs.map((s) => [s.security_id, s]));

  const quotes: Record<string, Quote> = {};
  const missing: Record<string, NoQuoteReason> = {};
  const fallback = new Map<string, NoQuoteReason>(); // securityId -> reason if no daily price either
  for (const id of ids) if (!byId.has(id)) missing[id] = "provider_error";

  // FX needs (decided up front: the count feeds the cache freshness formula).
  const fx: Record<string, FxRate> = {};
  const fxNeeded: string[] = [];
  for (const ccy of new Set([base, ...secs.map((s) => s.currency)])) {
    if (ccy === base) fx[ccy] = { rate: "1", asOf: now.toISOString(), source: "fixed", stale: false };
    else if (ccy === "GBX" && base === "GBP") fx[ccy] = { rate: "0.01", asOf: now.toISOString(), source: "fixed", stale: false };
    else if (ccy !== "GBX") fxNeeded.push(ccy); // GBX into a non-GBP base has no rate (omitted)
  }

  // ---- quotes: fresh cache first, then fetch the misses the budget allows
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
    const room = await remainingCredits(db, cfg, now);
    const batch = misses.slice(0, room);
    for (const m of misses.slice(room)) failed.set(m.sec.security_id, "budget");
    if (batch.length > 0) {
      try {
        const results = await spendCredits(db, cfg, now, batch.length, async () => {
          const r = await provider.quotes(
            batch.map((m) => ({ key: m.sec.security_id, symbol: m.sec.symbol, mic: m.sec.exchange, currency: m.sec.currency })),
          );
          return { value: r.results, credits: r.credits };
        });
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

  // ---- latest daily close for everything still without a quote
  if (fallback.size > 0) {
    const want = [...fallback.keys()];
    const { results } = await db
      .prepare(
        `SELECT p.security_id, p.date, p.close, p.source FROM prices_daily p
          WHERE p.security_id IN (${placeholders(want.length)})
            AND p.date = (SELECT MAX(date) FROM prices_daily WHERE security_id = p.security_id)`,
      )
      .bind(...want)
      .all<{ security_id: string; date: string; close: string; source: string }>();
    const rows = new Map(results.map((r) => [r.security_id, r]));
    for (const [id, reason] of fallback) {
      const row = rows.get(id);
      const sec = byId.get(id);
      if (row && sec) {
        quotes[id] = {
          price: row.close,
          previousClose: null,
          currency: sec.currency,
          asOf: `${row.date}T00:00:00Z`,
          source: row.source === "manual" ? "manual" : "twelvedata",
          marketOpen: null,
          stale: false,
        };
      } else missing[id] = reason;
    }
  }

  // ---- FX
  const fxKey = (ccy: string) => `fx:${ccy}:${base}`;
  const fxFallback: string[] = [];
  const fxMisses: { ccy: string; stale: Stamped<ProviderFxRate> | null }[] = [];
  for (const ccy of fxNeeded) {
    const stamped = provider ? await getStamped<ProviderFxRate>(cache, fxKey(ccy)) : null;
    if (stamped && isFresh(stamped, nowMs)) fx[ccy] = { ...stamped.value, source: "twelvedata", stale: false };
    else if (provider) fxMisses.push({ ccy, stale: stamped });
    else fxFallback.push(ccy);
  }
  if (provider && fxMisses.length > 0) {
    const room = await remainingCredits(db, cfg, now);
    const batch = fxMisses.slice(0, room);
    const got = new Map<string, ProviderFxRate>();
    if (batch.length > 0) {
      try {
        const results = await spendCredits(db, cfg, now, batch.length, async () => {
          const r = await provider.fx(batch.map((m) => ({ key: m.ccy, from: m.ccy, to: base })));
          return { value: r.results, credits: r.credits };
        });
        for (const [ccy, r] of results) if (!(r instanceof ProviderError)) got.set(ccy, r);
      } catch {
        // Falls through to stale copies and the daily table below.
      }
    }
    for (const m of fxMisses) {
      const r = got.get(m.ccy);
      if (r) {
        fx[m.ccy] = { ...r, source: "twelvedata", stale: false };
        await putStamped(cache, fxKey(m.ccy), r, openFreshSeconds(batchSize, cfg.dailyLimit), nowMs);
      } else if (m.stale) fx[m.ccy] = { ...m.stale.value, source: "twelvedata", stale: true };
      else fxFallback.push(m.ccy);
    }
  }
  if (fxFallback.length > 0) {
    const { results } = await db
      .prepare(
        `SELECT f.pair, f.date, f.rate FROM fx_daily f
          WHERE f.pair IN (${placeholders(fxFallback.length)})
            AND f.date = (SELECT MAX(date) FROM fx_daily WHERE pair = f.pair)`,
      )
      .bind(...fxFallback.map((ccy) => `${ccy}${base}`))
      .all<{ pair: string; date: string; rate: string }>();
    for (const r of results) {
      fx[r.pair.slice(0, 3)] = { rate: r.rate, asOf: `${r.date}T00:00:00Z`, source: "twelvedata", stale: true };
    }
  }

  const body: QuotesResponse = {
    base,
    quotes,
    missing,
    fx,
    budget: { usedToday: await usedToday(db, now), dailyLimit: cfg.dailyLimit, noKey: !cfg.apiKey },
  };
  return c.json(body);
});

// ---------------------------------------------------------------------- prices

interface PriceRow {
  date: string;
  close: string;
  source: string;
}
const dailyPrice = (r: PriceRow): DailyPrice => ({ date: r.date, close: r.close, source: r.source });

async function requireSecurity(db: D1Database, id: string): Promise<void> {
  const row = await db.prepare("SELECT 1 AS x FROM securities WHERE security_id = ?").bind(id).first();
  if (!row) throw new ApiError("not_found", "No such security.");
}

// GET /api/market/prices/:securityId?limit=  (newest first, default 30, max 365)
marketApp.get("/prices/:securityId", async (c) => {
  const id = c.req.param("securityId");
  const limit = parseLimit(c.req.query("limit"), 30, 365);
  await requireSecurity(c.env.DB, id);
  const { results } = await c.env.DB
    .prepare("SELECT date, close, source FROM prices_daily WHERE security_id = ? ORDER BY date DESC LIMIT ?")
    .bind(id, limit)
    .all<PriceRow>();
  return c.json(results.map(dailyPrice));
});

/** Positive decimal as a string or JSON number, returned in canonical form (as for trade prices). */
const closeField = z.union([z.string(), z.number()]).transform((v, ctx) => {
  const text = typeof v === "number" ? (Number.isFinite(v) ? String(v) : "") : v.trim();
  try {
    if (text.length > 0 && text.length <= 40) {
      const d = parseDecimal(text);
      if (sign(d) > 0) return formatDecimal(d);
      ctx.addIssue({ code: "custom", message: "must be above zero" });
      return z.NEVER;
    }
  } catch {
    // falls through to the message below
  }
  ctx.addIssue({ code: "custom", message: "must be a plain decimal such as 12.5 (no exponent)" });
  return z.NEVER;
});
const manualPriceSchema = z.strictObject({ close: closeField });

// PUT /api/market/prices/:securityId/:date  (trade)  body { close }
marketApp.put("/prices/:securityId/:date", requireRole("trade"), async (c) => {
  const id = c.req.param("securityId");
  const date = c.req.param("date");
  if (!isIsoDate(date)) throw new ApiError("bad_request", "date must be a real date as YYYY-MM-DD.");
  if (date > ukToday(getMarketDeps().now())) throw new ApiError("bad_request", "date cannot be after today (UK date).");
  const body = await parseBody(c.req.raw, manualPriceSchema);
  const db = c.env.DB;
  await requireSecurity(db, id);

  const before = await db
    .prepare("SELECT date, close, source FROM prices_daily WHERE security_id = ? AND date = ?")
    .bind(id, date)
    .first<PriceRow>();
  const after: DailyPrice = { date, close: body.close, source: "manual" };
  await writeWithAudit(db, {
    statements: [
      db
        .prepare(
          `INSERT INTO prices_daily (security_id, date, close, source) VALUES (?, ?, ?, 'manual')
           ON CONFLICT (security_id, date) DO UPDATE SET close = excluded.close, source = 'manual'`,
        )
        .bind(id, date, body.close),
    ],
    audit: {
      userId: c.var.user.userId,
      feature: "market",
      action: "price",
      tableName: "prices_daily",
      recordId: `${id}:${date}`,
      before: before ? dailyPrice(before) : undefined,
      after,
      requestId: c.var.requestId,
    },
  });
  return c.json(after);
});
