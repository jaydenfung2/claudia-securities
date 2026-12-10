// @vitest-environment node
import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../worker/index";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../worker/testing";
import type { Env } from "../../worker/types";
import { resetMinuteWindow } from "../market/budget";
import { createMemoryCache } from "../market/cache";
import { resetMarketDeps, setMarketDeps } from "../market/deps";

const KEY = "SECRET-KEY-123";
let keys: Awaited<ReturnType<typeof createKeys>>;
let ctx: ReturnType<typeof createFakeD1>;
let clock: Date;
let calls: URL[];
let handler: (url: URL) => unknown;

const EMAIL = { admin: undefined, view: "view@example.com", trade: "trade@example.com" } as const;

beforeEach(async () => {
  keys = await createKeys();
  ctx = createFakeD1();
  seedUsers(ctx.raw);
  ctx.raw.exec(`INSERT INTO users (user_id, email, username, initials, role) VALUES ('u_trade','trade@example.com','trader','TR','trade')`);
  clock = new Date("2026-12-10T10:00:00Z");
  calls = [];
  handler = defaultHandler;
  resetMinuteWindow();
  setMarketDeps({
    now: () => clock,
    cache: createMemoryCache(() => clock.getTime()),
    fetch: (async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      calls.push(url);
      const out = handler(url);
      return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 });
    }) as typeof fetch,
  });
});
afterEach(() => resetMarketDeps());

const quoteBody = (symbol: string) => ({
  symbol,
  currency: "USD",
  timestamp: 1700000000,
  close: "10.5",
  previous_close: "10",
  is_market_open: true,
});
function defaultHandler(url: URL): unknown {
  const symbols = (url.searchParams.get("symbol") ?? "").split(",");
  if (url.pathname === "/quote") {
    return symbols.length === 1 ? quoteBody(symbols[0] as string) : Object.fromEntries(symbols.map((s) => [s, quoteBody(s)]));
  }
  if (url.pathname === "/exchange_rate") {
    const one = (s: string) => ({ symbol: s, rate: 0.8, timestamp: 1700000000 });
    return symbols.length === 1 ? one(symbols[0] as string) : Object.fromEntries(symbols.map((s) => [s, one(s)]));
  }
  if (url.pathname === "/symbol_search") {
    return {
      status: "ok",
      data: [
        { symbol: "MSFT", instrument_name: "Microsoft", exchange: "NASDAQ", mic_code: "XNAS", instrument_type: "Common Stock", country: "United States", currency: "USD" },
        { symbol: "MSFTX", instrument_name: "New", exchange: "NASDAQ", mic_code: "XNAS", instrument_type: "Common Stock", country: "United States", currency: "USD" },
      ],
    };
  }
  return { code: 404, status: "error", message: "?" };
}

async function call(method: string, path: string, opts: { as?: keyof typeof EMAIL; body?: unknown; env?: Partial<Env> } = {}) {
  const app = createApp({ jwks: keys.jwks });
  const email = EMAIL[opts.as ?? "admin"];
  const headers = new Headers({ "Cf-Access-Jwt-Assertion": await keys.sign(email ? { email } : {}) });
  if (opts.body !== undefined) headers.set("Content-Type", "application/json");
  const res = await app.fetch(
    new Request(`https://pm.example.com${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }),
    makeEnv(ctx.d1, opts.env),
  );
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, text, json: (text ? JSON.parse(text) : null) as any };
}

const withKey = (extra: Partial<Env> = {}): Partial<Env> => ({ TWELVE_DATA_API_KEY: KEY, ...extra });

function seedSecurities(n = 0) {
  ctx.raw.exec(`
    INSERT INTO securities (security_id, symbol, exchange, name, asset_class, currency) VALUES
      ('s_aapl','AAPL','XNAS','Apple','equity','USD'),
      ('s_msft','MSFT','XNAS','Microsoft','equity','USD'),
      ('s_vod','VOD','XLON','Vodafone','equity','GBX'),
      ('s_bp','BP','XLON','BP','equity','GBX');
  `);
  for (let i = 0; i < n; i++) {
    ctx.raw.exec(`INSERT INTO securities (security_id, symbol, exchange, name, asset_class, currency) VALUES ('s_x${i}','X${i}','XNYS','X${i}','equity','USD')`);
  }
}
const usage = () => ctx.raw.prepare("SELECT credits FROM provider_usage").all() as { credits: number }[];
const quoteCalls = () => calls.filter((u) => u.pathname === "/quote");

describe("quotes", () => {
  it("validates ids and base", async () => {
    expect((await call("GET", "/api/market/quotes")).status).toBe(400);
    expect((await call("GET", "/api/market/quotes?ids=a&base=GB")).status).toBe(400);
    const many = Array.from({ length: 101 }, (_, i) => `s${i}`).join(",");
    expect((await call("GET", `/api/market/quotes?ids=${many}`)).status).toBe(400);
  });

  it("reports unknown ids as provider_error and no_key without a key", async () => {
    seedSecurities();
    const r = await call("GET", "/api/market/quotes?ids=s_aapl,nope");
    expect(r.status).toBe(200);
    expect(r.json.missing).toEqual({ s_aapl: "no_key", nope: "provider_error" });
    expect(r.json.budget).toEqual({ usedToday: 0, dailyLimit: 800, noKey: true });
    expect(calls).toHaveLength(0);
  });

  it("fetches as many symbols as the minute budget allows, the rest are missing budget", async () => {
    seedSecurities(10); // 10 US symbols
    const ids = Array.from({ length: 10 }, (_, i) => `s_x${i}`).join(",");
    const r = await call("GET", `/api/market/quotes?ids=${ids}`, { env: withKey() });
    expect(Object.keys(r.json.quotes)).toHaveLength(8);
    expect(Object.keys(r.json.missing)).toEqual(["s_x8", "s_x9"]);
    expect(r.json.missing["s_x8"]).toBe("budget");
    expect(quoteCalls()).toHaveLength(1);
    expect(quoteCalls()[0]?.searchParams.get("symbol")?.split(",")).toHaveLength(8);
    expect(r.json.budget.usedToday).toBe(8);
    // The USD FX rate could not be fetched: no credits left, no stored rate.
    expect(r.json.fx["USD"]).toBeUndefined();
    expect(r.json.fx["GBP"]).toMatchObject({ rate: "1", source: "fixed" });
    expect(calls.filter((u) => u.pathname === "/exchange_rate")).toHaveLength(0);
  });

  it("serves a repeat from cache without a provider call, and counts credits in provider_usage", async () => {
    seedSecurities();
    const first = await call("GET", "/api/market/quotes?ids=s_aapl,s_msft", { env: withKey() });
    expect(first.json.quotes["s_aapl"]).toMatchObject({ price: "10.5", previousClose: "10", source: "twelvedata", stale: false, marketOpen: true, currency: "USD" });
    // 2 quotes + 1 FX pair
    expect(usage()).toEqual([{ credits: 3 }]);
    expect(first.json.fx["USD"]).toMatchObject({ rate: "0.8", source: "twelvedata", stale: false });
    const before = calls.length;
    const second = await call("GET", "/api/market/quotes?ids=s_aapl,s_msft", { env: withKey() });
    expect(calls.length).toBe(before);
    expect(second.json.quotes["s_aapl"].stale).toBe(false);
    expect(second.json.budget.usedToday).toBe(3);
    expect(usage()).toEqual([{ credits: 3 }]);
  });

  it("fetches again once the entry is no longer fresh, then serves stale when budget is gone", async () => {
    seedSecurities();
    await call("GET", "/api/market/quotes?ids=s_aapl", { env: withKey() });
    clock = new Date(clock.getTime() + 2 * 3600 * 1000); // past any freshness, minute window clear
    ctx.raw.exec(`UPDATE provider_usage SET credits = 800`);
    const r = await call("GET", "/api/market/quotes?ids=s_aapl", { env: withKey() });
    expect(r.json.quotes["s_aapl"]).toMatchObject({ price: "10.5", stale: true });
    expect(r.json.missing).toEqual({});
  });

  it("stops calling the provider at 95% of the daily limit", async () => {
    seedSecurities();
    ctx.raw.exec(`INSERT INTO provider_usage (provider, day, credits) VALUES ('twelvedata','2026-12-10',95)`);
    const r = await call("GET", "/api/market/quotes?ids=s_aapl", { env: withKey({ TWELVE_DATA_DAILY_CREDITS: "100" }) });
    expect(calls).toHaveLength(0);
    expect(r.json.missing["s_aapl"]).toBe("budget");
    expect(r.json.budget).toEqual({ usedToday: 95, dailyLimit: 100, noKey: false });
    // 94 used still leaves one credit
    ctx.raw.exec(`UPDATE provider_usage SET credits = 94`);
    const r2 = await call("GET", "/api/market/quotes?ids=s_aapl", { env: withKey({ TWELVE_DATA_DAILY_CREDITS: "100" }) });
    expect(r2.json.quotes["s_aapl"]).toBeDefined();
    expect(usage()).toEqual([{ credits: 95 }]);
  });

  it("uses a new usage row for a new UTC day", async () => {
    seedSecurities();
    ctx.raw.exec(`INSERT INTO provider_usage (provider, day, credits) VALUES ('twelvedata','2026-12-09',790)`);
    const r = await call("GET", "/api/market/quotes?ids=s_aapl", { env: withKey() });
    expect(r.json.quotes["s_aapl"]).toBeDefined();
    expect(r.json.budget.usedToday).toBe(2); // quote + USD FX
  });

  it("treats a provider 429 as the minute used up", async () => {
    seedSecurities();
    handler = () => ({ code: 429, message: "slow down", status: "error" });
    const r = await call("GET", "/api/market/quotes?ids=s_aapl", { env: withKey() });
    expect(r.json.missing["s_aapl"]).toBe("budget");
    expect(usage()).toEqual([]);
    const n = calls.length;
    handler = defaultHandler;
    const again = await call("GET", "/api/market/quotes?ids=s_aapl", { env: withKey() });
    expect(calls.length).toBe(n);
    expect(again.json.missing["s_aapl"]).toBe("budget");
    // a minute later it works
    clock = new Date(clock.getTime() + 61_000);
    const later = await call("GET", "/api/market/quotes?ids=s_aapl", { env: withKey() });
    expect(later.json.quotes["s_aapl"]).toBeDefined();
  });

  it("reports provider_error for a symbol the provider rejects", async () => {
    seedSecurities();
    handler = (url) =>
      url.pathname === "/quote" ? { code: 404, message: "not found", status: "error" } : defaultHandler(url);
    const r = await call("GET", "/api/market/quotes?ids=s_aapl", { env: withKey() });
    expect(r.json.missing["s_aapl"]).toBe("provider_error");
  });

  it("London security: not_covered without a manual price, manual price as fallback, GBX fx fixed", async () => {
    seedSecurities();
    ctx.raw.exec(`INSERT INTO prices_daily (security_id, date, close, source) VALUES
      ('s_vod','2026-12-08','70','manual'), ('s_vod','2026-12-09','72.5','manual')`);
    const r = await call("GET", "/api/market/quotes?ids=s_vod,s_bp,s_aapl", { env: withKey() });
    expect(r.json.quotes["s_vod"]).toEqual({
      price: "72.5",
      previousClose: null,
      currency: "GBX",
      asOf: "2026-12-09T00:00:00Z",
      source: "manual",
      marketOpen: null,
      stale: false,
    });
    expect(r.json.missing["s_bp"]).toBe("not_covered");
    expect(r.json.quotes["s_aapl"]).toBeDefined();
    expect(r.json.fx["GBX"]).toMatchObject({ rate: "0.01", source: "fixed", stale: false });
    expect(r.json.fx["GBP"]).toMatchObject({ rate: "1", source: "fixed" });
    expect(r.json.fx["USD"]).toMatchObject({ rate: "0.8", source: "twelvedata" });
    expect(quoteCalls().map((u) => u.searchParams.get("symbol"))).toEqual(["AAPL"]);
    expect(calls.find((u) => u.pathname === "/exchange_rate")?.searchParams.get("symbol")).toBe("USD/GBP");
  });

  it("falls back to the latest daily price (source twelvedata) and to fx_daily", async () => {
    seedSecurities();
    handler = () => new Response("{}", { status: 500 });
    ctx.raw.exec(`INSERT INTO prices_daily VALUES ('s_aapl','2026-12-09','150.1','twelvedata')`);
    ctx.raw.exec(`INSERT INTO fx_daily VALUES ('USDGBP','2026-12-08','0.79'), ('USDGBP','2026-12-09','0.791')`);
    const r = await call("GET", "/api/market/quotes?ids=s_aapl", { env: withKey() });
    expect(r.json.quotes["s_aapl"]).toMatchObject({ price: "150.1", source: "twelvedata", marketOpen: null, stale: false });
    expect(r.json.fx["USD"]).toEqual({ rate: "0.791", asOf: "2026-12-09T00:00:00Z", source: "twelvedata", stale: true });
  });

  it("never leaks the key", async () => {
    seedSecurities();
    handler = () => ({ code: 500, message: `boom ${KEY}`, status: "error" });
    const r = await call("GET", "/api/market/quotes?ids=s_aapl,s_msft", { env: withKey() });
    expect(r.text).not.toContain(KEY);
  });
});

describe("search", () => {
  it("needs q of 2..40 characters", async () => {
    expect((await call("GET", "/api/market/search?q=a", { env: withKey() })).status).toBe(400);
    expect((await call("GET", `/api/market/search?q=${"a".repeat(41)}`, { env: withKey() })).status).toBe(400);
  });

  it("returns 503 without a key", async () => {
    const r = await call("GET", "/api/market/search?q=msft");
    expect(r.status).toBe(503);
    expect(r.json.error.message).toBe("Twelve Data key not set. Add TWELVE_DATA_API_KEY to .dev.vars.");
  });

  it("sets existingSecurityId, caches per lower-cased query, and costs one credit", async () => {
    seedSecurities();
    const r = await call("GET", "/api/market/search?q=MSFT", { as: "view", env: withKey() });
    expect(r.status).toBe(200);
    expect(r.json).toEqual([
      { symbol: "MSFT", name: "Microsoft", exchange: "XNAS", currency: "USD", assetClass: "equity", country: "United States", livePrices: true, existingSecurityId: "s_msft" },
      { symbol: "MSFTX", name: "New", exchange: "XNAS", currency: "USD", assetClass: "equity", country: "United States", livePrices: true, existingSecurityId: null },
    ]);
    await call("GET", "/api/market/search?q=msft", { env: withKey() });
    expect(calls).toHaveLength(1);
    expect(usage()).toEqual([{ credits: 1 }]);
  });

  it("returns 429 when the budget is used up and 502 on a provider error", async () => {
    ctx.raw.exec(`INSERT INTO provider_usage (provider, day, credits) VALUES ('twelvedata','2026-12-10',800)`);
    const limited = await call("GET", "/api/market/search?q=msft", { env: withKey() });
    expect(limited.status).toBe(429);
    expect(limited.json.error.message).toBe("Price provider limit reached. Try again in a minute.");
    ctx.raw.exec(`DELETE FROM provider_usage`);
    handler = () => new Response("nope", { status: 500 });
    const bad = await call("GET", "/api/market/search?q=msft", { env: withKey() });
    expect(bad.status).toBe(502);
    expect(bad.text).not.toContain(KEY);
  });
});

describe("prices", () => {
  it("lists newest first with a limit, 404 for an unknown security", async () => {
    seedSecurities();
    ctx.raw.exec(`INSERT INTO prices_daily VALUES ('s_aapl','2026-12-01','1','manual'),('s_aapl','2026-12-03','3','twelvedata'),('s_aapl','2026-12-02','2','manual')`);
    const r = await call("GET", "/api/market/prices/s_aapl?limit=2");
    expect(r.json).toEqual([
      { date: "2026-12-03", close: "3", source: "twelvedata" },
      { date: "2026-12-02", close: "2", source: "manual" },
    ]);
    expect((await call("GET", "/api/market/prices/s_aapl?limit=0")).status).toBe(400);
    expect((await call("GET", "/api/market/prices/nope")).status).toBe(404);
  });

  it("PUT upserts a manual close with an audit row, view role is refused", async () => {
    seedSecurities();
    ctx.raw.exec(`INSERT INTO prices_daily VALUES ('s_vod','2026-12-09','70','twelvedata')`);
    const r = await call("PUT", "/api/market/prices/s_vod/2026-12-09", { as: "trade", body: { close: "72.50" } });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ date: "2026-12-09", close: "72.5", source: "manual" });
    expect(ctx.raw.prepare("SELECT close, source FROM prices_daily WHERE security_id='s_vod'").all()).toEqual([{ close: "72.5", source: "manual" }]);
    const audit = ctx.raw.prepare("SELECT feature, action, table_name, record_id, before, after FROM audit_log").all() as Record<string, string>[];
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ feature: "market", action: "price", table_name: "prices_daily", record_id: "s_vod:2026-12-09" });
    expect(JSON.parse(audit[0]?.["before"] as string)).toEqual({ date: "2026-12-09", close: "70", source: "twelvedata" });
    expect(JSON.parse(audit[0]?.["after"] as string)).toEqual({ date: "2026-12-09", close: "72.5", source: "manual" });

    // today (UK) is allowed and a new row has no "before"
    const today = await call("PUT", "/api/market/prices/s_vod/2026-12-10", { as: "trade", body: { close: 73 } });
    expect(today.status).toBe(200);
    const last = ctx.raw.prepare("SELECT before FROM audit_log ORDER BY rowid DESC LIMIT 1").get() as { before: string | null };
    expect(last.before).toBeNull();

    const view = await call("PUT", "/api/market/prices/s_vod/2026-12-09", { as: "view", body: { close: "1" } });
    expect(view.status).toBe(403);
  });

  it("PUT validates date, close and security", async () => {
    seedSecurities();
    const put = (path: string, body: unknown) => call("PUT", `/api/market/prices/${path}`, { as: "trade", body });
    expect((await put("s_vod/2026-12-11", { close: "1" })).status).toBe(400); // future
    expect((await put("s_vod/2026-02-30", { close: "1" })).status).toBe(400); // not a date
    expect((await put("s_vod/12-01-2026", { close: "1" })).status).toBe(400);
    for (const close of ["0", "-1", "abc", "1e5", "", null]) {
      expect((await put("s_vod/2026-12-09", { close })).status).toBe(400);
    }
    expect((await put("s_vod/2026-12-09", { close: "1", extra: 1 })).status).toBe(400);
    expect((await put("nope/2026-12-09", { close: "1" })).status).toBe(404);
    expect(ctx.raw.prepare("SELECT COUNT(*) AS n FROM audit_log").get()).toEqual({ n: 0 });
  });
});
