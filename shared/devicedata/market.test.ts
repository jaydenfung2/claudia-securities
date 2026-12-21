// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HistoryResponse, QuotesResponse } from "../api/market";
import { PlatformNetworkError } from "../platform";
import { deviceDataRoutes } from "./index";
import { installHarness, listing, uninstallHarness, type ExternalCall, type Harness } from "./testing";

let h: Harness;

async function get(path: string, query = "") {
  for (const route of deviceDataRoutes) {
    const names: string[] = [];
    const re = new RegExp(`^${route.pattern.replace(/:(\w+)/g, (_m, n: string) => (names.push(n), "([^/]+)"))}$`);
    const m = re.exec(path);
    if (!m) continue;
    const params = Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1] as string)]));
    return route.handler({ path, params, query: new URLSearchParams(query) });
  }
  throw new Error(`no route for ${path}`);
}

const quoteBody = (symbol: string, over: Record<string, unknown> = {}) => ({
  symbol, currency: "USD", timestamp: 1700000000, close: "10.5", previous_close: "10", is_market_open: true, ...over,
});
const series = (rows: [string, string][], currency = "USD") => ({
  meta: { symbol: "NVDA", currency },
  values: rows.map(([d, c]) => ({ datetime: d, open: c, high: c, low: c, close: c, volume: "100" })),
  status: "ok",
});

function provider(call: ExternalCall): unknown {
  const symbols = (call.url.searchParams.get("symbol") ?? "").split(",");
  const p = call.url.pathname;
  if (p === "/quote") return symbols.length === 1 ? quoteBody(symbols[0] as string) : Object.fromEntries(symbols.map((s) => [s, quoteBody(s)]));
  if (p === "/exchange_rate") {
    const one = (s: string) => ({ symbol: s, rate: 0.8, timestamp: 1700000000 });
    return symbols.length === 1 ? one(symbols[0] as string) : Object.fromEntries(symbols.map((s) => [s, one(s)]));
  }
  if (p === "/time_series") return series([["2026-12-08", "9"], ["2026-12-09", "10"]]);
  if (p === "/logo") return { meta: { symbol: "NVDA" }, url: "https://logo.example/nvda.png" };
  return { code: 404, status: "error", message: "?" };
}
const count = (path: string) => h.calls.filter((c) => c.url.pathname === path).length;

beforeEach(() => {
  h = installHarness();
  h.respond(provider);
  for (const l of [
    listing({ listingId: "XNAS:NVDA", securityId: "s_nvda" }),
    listing({ listingId: "XNAS:AAPL" }),
    listing({ listingId: "XLON:VOD", securityId: "s_vod", currency: "GBX" }),
    listing({ listingId: "XNYS:EUR", currency: "EUR" }),
  ]) h.listings.set(l.listingId, l);
});
afterEach(uninstallHarness);

describe("route table", () => {
  it("lists the filings pattern before the summary pattern", () => {
    const p = deviceDataRoutes.map((r) => r.pattern);
    expect(p.indexOf("/api/fundamentals/:listingId/filings")).toBeLessThan(p.indexOf("/api/fundamentals/:listingId"));
    expect(p).toContain("/api/market/quotes");
  });
});

describe("quotes", () => {
  it("converts through FX, keeps GBX fixed, never sends the key, and reports budget use", async () => {
    const r = (await get("/api/market/quotes", "ids=XNAS:NVDA,XNYS:EUR,XLON:VOD&base=GBP")) as QuotesResponse;
    expect(r.quotes["XNAS:NVDA"]).toMatchObject({ price: "10.5", currency: "USD", source: "twelvedata", stale: false });
    expect(r.missing["XLON:VOD"]).toBe("not_covered");
    expect(r.fx["USD"]).toMatchObject({ rate: "0.8", source: "twelvedata", stale: false });
    expect(r.fx["GBP"]).toMatchObject({ rate: "1", source: "fixed" });
    expect(r.fx["GBX"]).toMatchObject({ rate: "0.01", source: "fixed" });
    expect(r.budget).toEqual({ usedToday: 4, dailyLimit: 800, noKey: false });
    for (const c of h.calls) {
      expect(["twelvedata", "yahoo"]).toContain(c.source);
      expect(c.pathAndQuery).not.toContain("apikey");
    }
    expect(h.calls.some((c) => c.source === "yahoo" && c.url.pathname.includes("VOD.L"))).toBe(true);
    expect(h.calls.find((c) => c.url.pathname === "/exchange_rate")?.url.searchParams.get("symbol")).toBe("USD/GBP,EUR/GBP");
  });

  it("serves fresh quotes from cache, then refetches after the freshness window", async () => {
    await get("/api/market/quotes", "ids=XNAS:NVDA");
    await get("/api/market/quotes", "ids=XNAS:NVDA");
    expect(count("/quote")).toBe(1);
    h.clock.now = new Date(h.clock.now.getTime() + 3 * 3600 * 1000);
    await get("/api/market/quotes", "ids=XNAS:NVDA");
    expect(count("/quote")).toBe(2);
  });

  it("bypasses fresh provider caches on explicit ticket refresh", async () => {
    await get("/api/market/quotes", "ids=XNAS:NVDA");
    await get("/api/market/quotes", "ids=XNAS:NVDA&refresh=1");
    expect(count("/quote")).toBe(2);
  });

  it("serves a stale quote when the network fails", async () => {
    await get("/api/market/quotes", "ids=XNAS:NVDA&base=USD");
    h.clock.now = new Date(h.clock.now.getTime() + 3 * 3600 * 1000);
    h.respond(() => new PlatformNetworkError());
    const r = (await get("/api/market/quotes", "ids=XNAS:NVDA&base=USD")) as QuotesResponse;
    expect(r.quotes["XNAS:NVDA"]).toMatchObject({ price: "10.5", stale: true });
    expect(r.missing["XNAS:NVDA"]).toBeUndefined();
  });

  it("without a key: manual close fallback, else no_key, noKey flag, no outside calls", async () => {
    h.setKey(false);
    h.closes.set("s_nvda", [{ date: "2026-12-08", close: "9" }, { date: "2026-12-09", close: "9.5" }]);
    const r = (await get("/api/market/quotes", "ids=XNAS:NVDA,XNAS:AAPL,nope:x&base=USD")) as QuotesResponse;
    expect(r.quotes["XNAS:NVDA"]).toEqual({
      price: "9.5", previousClose: null, currency: "USD", asOf: "2026-12-09T00:00:00Z", source: "manual", marketOpen: null, stale: false,
    });
    expect(r.missing["XNAS:AAPL"]).toBe("no_key");
    expect(r.missing["nope:x"]).toBe("provider_error");
    expect(r.budget.noKey).toBe(true);
    expect(h.calls.every((c) => c.source === "yahoo")).toBe(true);
  });

  it("uses Yahoo Finance fallback for non-US listings and CASH securities when Twelve Data misses", async () => {
    h.listings.set("CASH:USD", listing({ listingId: "CASH:USD", securityId: "sec_cash_usd", symbol: "USD", exchange: "CASH", assetClass: "cash", currency: "GBP" }));
    h.setKey(false);
    h.respond((call) => {
      if (call.source === "yahoo" && call.url.pathname.includes("VOD.L")) {
        return { chart: { result: [{ meta: { currency: "GBp", regularMarketPrice: 72.5, regularMarketTime: 1700000000 } }] } };
      }
      if (call.source === "yahoo" && call.url.pathname.includes("USDGBP")) {
        return { chart: { result: [{ meta: { currency: "GBP", regularMarketPrice: 0.785, regularMarketTime: 1700000000 } }] } };
      }
      return { chart: { result: null } };
    });
    const r = (await get("/api/market/quotes", "ids=XLON:VOD,CASH:USD&base=GBP")) as QuotesResponse;
    expect(r.quotes["XLON:VOD"]).toMatchObject({ price: "72.5", currency: "GBX", source: "yahoo", stale: false });
    expect(r.fx["USD"]).toMatchObject({ rate: "0.785", source: "yahoo", stale: false });
    expect(r.quotes["CASH:USD"]).toMatchObject({ price: "0.785", currency: "GBP", source: "yahoo", stale: false });
  });

  it("uses the quotes lane (70% of the day) and answers budget when it is spent", async () => {
    h.blobs.set("usage/twelvedata/2026-12-10.json", JSON.stringify({ credits: 560 }));
    const r = (await get("/api/market/quotes", "ids=XNAS:NVDA&base=USD")) as QuotesResponse;
    expect(r.missing["XNAS:NVDA"]).toBe("budget");
    expect(count("/quote")).toBe(0);
    expect(r.budget.usedToday).toBe(560);
  });

  it("limits a batch to the minute window and reports the rest as budget", async () => {
    for (let i = 0; i < 10; i++) h.listings.set(`XNAS:T${i}`, listing({ listingId: `XNAS:T${i}` }));
    const ids = Array.from({ length: 10 }, (_, i) => `XNAS:T${i}`).join(",");
    const r = (await get("/api/market/quotes", `ids=${ids}&base=USD`)) as QuotesResponse;
    expect(Object.keys(r.quotes)).toHaveLength(8);
    expect(Object.values(r.missing).filter((x) => x === "budget")).toHaveLength(2);
  });

  it("rejects bad input", async () => {
    await expect(get("/api/market/quotes", "")).rejects.toMatchObject({ status: 400, code: "bad_request" });
    await expect(get("/api/market/quotes", "ids=a&base=pound")).rejects.toMatchObject({ status: 400 });
  });
});

describe("prices", () => {
  it("returns manual closes newest first with a limit, 404 for unknown", async () => {
    h.closes.set("s_nvda", [{ date: "2026-12-07", close: "8" }, { date: "2026-12-08", close: "9" }, { date: "2026-12-09", close: "9.5" }]);
    expect(await get("/api/market/prices/s_nvda", "limit=2")).toEqual([
      { date: "2026-12-09", close: "9.5", source: "manual" },
      { date: "2026-12-08", close: "9", source: "manual" },
    ]);
    await expect(get("/api/market/prices/s_nope")).rejects.toMatchObject({ status: 404, code: "not_found" });
    await expect(get("/api/market/prices/s_nvda", "limit=0")).rejects.toMatchObject({ status: 400 });
  });
});

describe("history", () => {
  it("fetches once, then refetches only after the next US close boundary", async () => {
    const first = (await get("/api/market/history/XNAS:NVDA")) as HistoryResponse;
    expect(first).toMatchObject({ source: "twelvedata", stale: false, reason: null, currency: "USD", fetchedAt: "2026-12-10T10:00:00.000Z" });
    expect(first.bars.map((b) => b.close)).toEqual([9, 10]);
    h.clock.now = new Date("2026-12-10T20:00:00Z"); // 15:00 New York, before the 16:30 close
    await get("/api/market/history/XNAS:NVDA");
    expect(count("/time_series")).toBe(1);
    h.clock.now = new Date("2026-12-10T22:00:00Z"); // after the close
    const again = (await get("/api/market/history/XNAS:NVDA")) as HistoryResponse;
    expect(count("/time_series")).toBe(2);
    expect(again.fetchedAt).toBe("2026-12-10T22:00:00.000Z");
  });

  it("serves the stored copy as stale on network failure, and empty provider_error without one", async () => {
    h.respond(() => new PlatformNetworkError());
    expect(await get("/api/market/history/XNAS:NVDA")).toMatchObject({ bars: [], reason: "provider_error", stale: false });
    h.respond(provider);
    await get("/api/market/history/XNAS:NVDA");
    h.clock.now = new Date("2026-12-11T22:00:00Z");
    h.respond(() => new PlatformNetworkError());
    const r = (await get("/api/market/history/XNAS:NVDA")) as HistoryResponse;
    expect(r).toMatchObject({ stale: true, reason: "provider_error" });
    expect(r.bars).toHaveLength(2);
  });

  it("answers no_key with the stored copy, and budget with retryAfterSeconds from the minute window", async () => {
    h.setKey(false);
    expect(await get("/api/market/history/XNAS:NVDA")).toMatchObject({ reason: "no_key", bars: [], source: "twelvedata" });
    h.setKey(true);
    for (let i = 0; i < 8; i++) h.listings.set(`XNAS:H${i}`, listing({ listingId: `XNAS:H${i}` }));
    for (let i = 0; i < 8; i++) await get(`/api/market/history/XNAS:H${i}`);
    const r = (await get("/api/market/history/XNAS:NVDA")) as HistoryResponse;
    expect(r.reason).toBe("budget");
    expect(r.retryAfterSeconds).toBe(60);
    h.clock.now = new Date(h.clock.now.getTime() + 61_000);
    expect(((await get("/api/market/history/XNAS:NVDA")) as HistoryResponse).reason).toBeNull();
  });

  it("serves manual closes for markets the plan does not price, and FX pairs from the provider", async () => {
    h.closes.set("s_vod", [{ date: "2026-12-09", close: "72.5" }]);
    const vod = (await get("/api/market/history/XLON:VOD")) as HistoryResponse;
    expect(vod).toMatchObject({ source: "manual", reason: null, fetchedAt: null, currency: "GBX" });
    expect(vod.bars[0]).toMatchObject({ close: 72.5, volume: null });
    expect(count("/time_series")).toBe(0);
    h.closes.delete("s_vod");
    expect(await get("/api/market/history/XLON:VOD")).toMatchObject({ reason: "not_covered", bars: [] });

    const fx = (await get("/api/market/history/FX:GBPUSD")) as HistoryResponse;
    expect(fx.listingId).toBe("FX:GBPUSD");
    expect(h.calls.find((c) => c.url.pathname === "/time_series")?.url.searchParams.get("symbol")).toBe("GBP/USD");
    await expect(get("/api/market/history/XNAS:NOPE")).rejects.toMatchObject({ status: 404 });
  });
});

describe("logo", () => {
  it("caches the url for 30 days, then refetches, keeping the old url on failure", async () => {
    expect(await get("/api/market/logo/XNAS:NVDA")).toEqual({ url: "https://logo.example/nvda.png" });
    await get("/api/market/logo/XNAS:NVDA");
    expect(count("/logo")).toBe(1);
    h.clock.now = new Date(h.clock.now.getTime() + 31 * 86_400_000);
    h.respond(() => new PlatformNetworkError());
    expect(await get("/api/market/logo/XNAS:NVDA")).toEqual({ url: "https://logo.example/nvda.png" });
    h.respond(provider);
    await get("/api/market/logo/XNAS:NVDA");
    expect(count("/logo")).toBe(3); // first, failed refetch, successful refetch
  });

  it("returns null for uncovered markets and without a key, 404 for unknown", async () => {
    expect(await get("/api/market/logo/XLON:VOD")).toEqual({ url: null });
    h.setKey(false);
    expect(await get("/api/market/logo/XNAS:AAPL")).toEqual({ url: null });
    await expect(get("/api/market/logo/XNAS:NOPE")).rejects.toMatchObject({ status: 404 });
  });
});
