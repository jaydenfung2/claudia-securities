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

  it("stops quote calls at 70% of the daily limit", async () => {
    seedSecurities();
    ctx.raw.exec(`INSERT INTO provider_usage (provider, day, credits) VALUES ('twelvedata','2026-12-10',70)`);
    const r = await call("GET", "/api/market/quotes?ids=s_aapl", { env: withKey({ TWELVE_DATA_DAILY_CREDITS: "100" }) });
    expect(calls).toHaveLength(0);
    expect(r.json.missing["s_aapl"]).toBe("budget");
    expect(r.json.budget).toEqual({ usedToday: 70, dailyLimit: 100, noKey: false });
    // 69 used still leaves one credit
    ctx.raw.exec(`UPDATE provider_usage SET credits = 69`);
    const r2 = await call("GET", "/api/market/quotes?ids=s_aapl", { env: withKey({ TWELVE_DATA_DAILY_CREDITS: "100" }) });
    expect(r2.json.quotes["s_aapl"]).toBeDefined();
    expect(usage()).toEqual([{ credits: 70 }]);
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

// ---------------------------------------------------------------- listings, detail, history, logo

const NVDA_DIR = `INSERT INTO security_directory (directory_id, symbol, exchange, name, asset_class, currency, active) VALUES
  ('XNAS:NVDA','NVDA','XNAS','NVIDIA','equity','USD',1)`;

describe("quotes for listing ids", () => {
  it("quotes a directory-only ticker, keyed by the id as sent, with detail", async () => {
    ctx.raw.exec(NVDA_DIR);
    handler = (url) =>
      url.pathname === "/quote"
        ? { ...quoteBody("NVDA"), open: "10", high: "11", low: "9", volume: "1000", average_volume: "2000", fifty_two_week: { low: "5", high: "12" } }
        : defaultHandler(url);
    const r = await call("GET", "/api/market/quotes?ids=XNAS:NVDA", { env: withKey() });
    expect(r.json.quotes["XNAS:NVDA"]).toMatchObject({
      price: "10.5",
      detail: { open: "10", high: "11", low: "9", volume: "1000", averageVolume: "2000", week52Low: "5", week52High: "12" },
    });
    expect(r.json.missing).toEqual({});
  });

  it("reports a directory-only ticker as no_key without a key and unknown listings as provider_error", async () => {
    ctx.raw.exec(NVDA_DIR);
    const r = await call("GET", "/api/market/quotes?ids=XNAS:NVDA,XNAS:NOPE");
    expect(r.json.missing).toEqual({ "XNAS:NVDA": "no_key", "XNAS:NOPE": "provider_error" });
  });

  it("shares the cache with the securityId and prefers securities", async () => {
    seedSecurities();
    await call("GET", "/api/market/quotes?ids=s_aapl", { env: withKey() });
    const before = calls.length;
    const r = await call("GET", "/api/market/quotes?ids=XNAS:AAPL", { env: withKey() });
    expect(calls.length).toBe(before);
    expect(r.json.quotes["XNAS:AAPL"]).toMatchObject({ price: "10.5" });
  });

  it("falls back to the manual daily price of a securities listing", async () => {
    seedSecurities();
    ctx.raw.exec(`INSERT INTO prices_daily (security_id, date, close, source) VALUES ('s_vod','2026-12-09','70.5','manual')`);
    const r = await call("GET", "/api/market/quotes?ids=XLON:VOD", { env: withKey() });
    expect(r.json.quotes["XLON:VOD"]).toMatchObject({ price: "70.5", source: "manual" });
    expect(r.json.quotes["XLON:VOD"].detail).toBeUndefined();
  });
});

describe("listings", () => {
  it("resolves securities-only, directory-only and both (deduplicated), and 404s", async () => {
    seedSecurities();
    ctx.raw.exec(NVDA_DIR);
    ctx.raw.exec(`INSERT INTO security_directory (directory_id, symbol, exchange, name, asset_class, currency, active) VALUES
      ('XNAS:AAPL','AAPL','XNAS','Apple Inc','equity','USD',1), ('XNYS:AAPL','AAPL','XNYS','Apple NYSE','equity','USD',0)`);
    const sec = await call("GET", "/api/listings/resolve/VOD", { as: "view" });
    expect(sec.json).toEqual([
      { listingId: "XLON:VOD", symbol: "VOD", exchange: "XLON", name: "Vodafone", assetClass: "equity", currency: "GBX", securityId: "s_vod", active: true, source: "securities" },
    ]);
    const dir = await call("GET", "/api/listings/resolve/nvda");
    expect(dir.json).toEqual([
      { listingId: "XNAS:NVDA", symbol: "NVDA", exchange: "XNAS", name: "NVIDIA", assetClass: "equity", currency: "USD", securityId: null, active: true, source: "directory" },
    ]);
    const both = await call("GET", "/api/listings/resolve/AAPL");
    expect(both.json.map((l: { listingId: string; source: string; active: boolean }) => [l.listingId, l.source, l.active])).toEqual([
      ["XNAS:AAPL", "securities", true],
      ["XNYS:AAPL", "directory", false],
    ]);
    expect(both.json[0].name).toBe("Apple");
    const pref = await call("GET", "/api/listings/resolve/NASDAQ:AAPL");
    expect(pref.json).toHaveLength(1);
    expect((await call("GET", "/api/listings/resolve/ZZZZ")).status).toBe(404);
    expect((await call("GET", "/api/listings/resolve/XLON:NVDA")).status).toBe(404);
  });

  it("returns one listing by id", async () => {
    ctx.raw.exec(NVDA_DIR);
    const r = await call("GET", "/api/listings/XNAS:NVDA");
    expect(r.status).toBe(200);
    expect(r.json.source).toBe("directory");
    expect((await call("GET", "/api/listings/XNAS:NOPE")).status).toBe(404);
    expect((await call("GET", "/api/listings/garbage")).status).toBe(404);
  });
});

const series = (rows: [string, string][], currency = "USD") => ({
  meta: { symbol: "NVDA", currency },
  values: rows.map(([d, c]) => ({ datetime: d, open: c, high: c, low: c, close: c, volume: "100" })),
  status: "ok",
});

describe("history", () => {
  const histHandler = (url: URL) => (url.pathname === "/time_series" ? series([["2026-12-08", "9"], ["2026-12-09", "10"]]) : defaultHandler(url));
  const tsCalls = () => calls.filter((u) => u.pathname === "/time_series");

  it("fetches, stores in R2 and serves a fresh copy without another provider call", async () => {
    ctx.raw.exec(NVDA_DIR);
    handler = histHandler;
    const r = await call("GET", "/api/market/history/XNAS:NVDA", { env: withKey() });
    expect(r.json).toMatchObject({ listingId: "XNAS:NVDA", currency: "USD", source: "twelvedata", stale: false, reason: null, retryAfterSeconds: null });
    expect(r.json.bars.map((b: { date: string }) => b.date)).toEqual(["2026-12-08", "2026-12-09"]);
    expect(usage()).toEqual([{ credits: 1 }]);
    clock = new Date(clock.getTime() + 3600_000); // same US session
    await call("GET", "/api/market/history/XNAS:NVDA", { env: withKey() });
    expect(tsCalls()).toHaveLength(1);
  });

  it("refetches after the next US close", async () => {
    ctx.raw.exec(NVDA_DIR);
    handler = histHandler;
    await call("GET", "/api/market/history/XNAS:NVDA", { env: withKey() }); // Thu 10:00Z, before Thu close
    clock = new Date("2026-12-10T22:00:00Z"); // after 16:30 New York (21:30Z)
    await call("GET", "/api/market/history/XNAS:NVDA", { env: withKey() });
    expect(tsCalls()).toHaveLength(2);
    await call("GET", "/api/market/history/XNAS:NVDA", { env: withKey() });
    expect(tsCalls()).toHaveLength(2);
  });

  it("serves manual closes for a market the plan does not price", async () => {
    seedSecurities();
    ctx.raw.exec(`INSERT INTO prices_daily (security_id, date, close, source) VALUES ('s_vod','2026-12-09','71','manual'),('s_vod','2026-12-08','70','manual')`);
    const r = await call("GET", "/api/market/history/XLON:VOD", { env: withKey() });
    expect(r.json).toEqual({
      listingId: "XLON:VOD", currency: "GBX", source: "manual", fetchedAt: null, stale: false, reason: null, retryAfterSeconds: null,
      bars: [
        { date: "2026-12-08", open: 70, high: 70, low: 70, close: 70, volume: null },
        { date: "2026-12-09", open: 71, high: 71, low: 71, close: 71, volume: null },
      ],
    });
    const none = await call("GET", "/api/market/history/XLON:BP", { env: withKey() });
    expect(none.json).toMatchObject({ bars: [], reason: "not_covered" });
    expect(calls).toHaveLength(0);
  });

  it("serves an empty answer with no_key, and 404s for unknown listings", async () => {
    ctx.raw.exec(NVDA_DIR);
    const r = await call("GET", "/api/market/history/XNAS:NVDA");
    expect(r.json).toMatchObject({ bars: [], reason: "no_key", stale: false });
    expect((await call("GET", "/api/market/history/XNAS:NOPE", { env: withKey() })).status).toBe(404);
  });

  it("serves the stored copy as stale when the budget is out, with a retry hint for the minute window", async () => {
    ctx.raw.exec(NVDA_DIR);
    handler = histHandler;
    await call("GET", "/api/market/history/XNAS:NVDA", { env: withKey() });
    clock = new Date("2026-12-10T22:00:00Z");
    resetMinuteWindow();
    handler = () => ({ code: 429, message: "slow", status: "error" });
    const r = await call("GET", "/api/market/history/XNAS:NVDA", { env: withKey() });
    expect(r.json).toMatchObject({ stale: true, reason: "budget" });
    expect(r.json.bars).toHaveLength(2);
    expect(r.json.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(r.json.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("gives null retry when the daily cap is the limit, and empty bars with no stored copy", async () => {
    ctx.raw.exec(NVDA_DIR);
    ctx.raw.exec(`INSERT INTO provider_usage (provider, day, credits) VALUES ('twelvedata','2026-12-10',95)`);
    const r = await call("GET", "/api/market/history/XNAS:NVDA", { env: withKey({ TWELVE_DATA_DAILY_CREDITS: "100" }) });
    expect(r.json).toMatchObject({ bars: [], reason: "budget", retryAfterSeconds: null });
    expect(calls).toHaveLength(0);
  });

  it("uses the pages lane (95%) where quotes stop at 70%", async () => {
    ctx.raw.exec(NVDA_DIR);
    handler = histHandler;
    ctx.raw.exec(`INSERT INTO provider_usage (provider, day, credits) VALUES ('twelvedata','2026-12-10',80)`);
    const r = await call("GET", "/api/market/history/XNAS:NVDA", { env: withKey({ TWELVE_DATA_DAILY_CREDITS: "100" }) });
    expect(r.json.bars).toHaveLength(2);
  });

  it("reports provider_error on other failures", async () => {
    ctx.raw.exec(NVDA_DIR);
    handler = () => new Response("boom", { status: 500 });
    const r = await call("GET", "/api/market/history/XNAS:NVDA", { env: withKey() });
    expect(r.json).toMatchObject({ bars: [], reason: "provider_error" });
    expect(r.text).not.toContain(KEY);
  });

  it("serves an FX pair without a listing row", async () => {
    handler = (url) => (url.pathname === "/time_series" ? series([["2026-12-09", "1.25"]], "USD") : defaultHandler(url));
    const r = await call("GET", "/api/market/history/FX:GBPUSD", { env: withKey() });
    expect(r.json).toMatchObject({ listingId: "FX:GBPUSD", currency: "USD", source: "twelvedata" });
    expect(r.json.bars[0].volume).toBeNull();
    expect(calls[0]?.searchParams.get("symbol")).toBe("GBP/USD");
  });
});

describe("logo", () => {
  const logoCalls = () => calls.filter((u) => u.pathname === "/logo");
  it("fetches once, then serves from the store for 30 days", async () => {
    ctx.raw.exec(NVDA_DIR);
    handler = (url) => (url.pathname === "/logo" ? { meta: { symbol: "NVDA" }, url: "https://logo.example/nvda.png" } : defaultHandler(url));
    const r = await call("GET", "/api/market/logo/XNAS:NVDA", { env: withKey() });
    expect(r.json).toEqual({ url: "https://logo.example/nvda.png" });
    await call("GET", "/api/market/logo/XNAS:NVDA", { env: withKey() });
    expect(logoCalls()).toHaveLength(1);
    clock = new Date(clock.getTime() + 31 * 86_400_000);
    await call("GET", "/api/market/logo/XNAS:NVDA", { env: withKey() });
    expect(logoCalls()).toHaveLength(2);
  });

  it("returns null without a key, for unpriced markets and on failure", async () => {
    seedSecurities();
    ctx.raw.exec(NVDA_DIR);
    expect((await call("GET", "/api/market/logo/XNAS:NVDA")).json).toEqual({ url: null });
    expect((await call("GET", "/api/market/logo/XLON:VOD", { env: withKey() })).json).toEqual({ url: null });
    handler = () => new Response("boom", { status: 500 });
    expect((await call("GET", "/api/market/logo/XNAS:NVDA", { env: withKey() })).json).toEqual({ url: null });
    expect((await call("GET", "/api/market/logo/XNAS:NOPE", { env: withKey() })).status).toBe(404);
  });
});
