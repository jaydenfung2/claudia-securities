import { beforeEach, describe, expect, it } from "vitest";
import { api, ApiError } from "../api/client";
import { dbPutMany } from "./db";
import { startLocalData } from "./index";
import { syncNow } from "./sync";
import { useFreshLocalEnv } from "./setup";
import { json, ME, sec, syncResponse, trade } from "./testUtils";

const env = useFreshLocalEnv();

const pos = (securityId: string, symbol: string, quantity: string, over: Record<string, unknown> = {}) => ({
  portfolioId: "pf1",
  securityId,
  symbol,
  exchange: "XNAS",
  name: symbol,
  assetClass: "equity",
  currency: "USD",
  quantity,
  avgCost: "1",
  realisedPnl: "0",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...over,
});

const dirRow = (symbol: string, name: string, over: Record<string, unknown> = {}) => ({
  directoryId: `XNAS:${symbol}`,
  symbol,
  exchange: "XNAS",
  name,
  assetClass: "equity",
  currency: "USD",
  active: true,
  cik: null,
  ...over,
});

const data = syncResponse({
  portfolios: [
    { portfolioId: "pf1", name: "Zed", baseCurrency: "GBP", strategy: null, createdAt: "x", version: 1 },
    { portfolioId: "pf2", name: "Alpha", baseCurrency: "USD", strategy: null, createdAt: "x", version: 1 },
  ],
  securities: [
    sec("s1", "MSFT", "Microsoft Corporation"),
    sec("s2", "AAPL", "Apple Inc."),
    sec("s3", "MSFT", "Microsoft London", { exchange: "XLON", currency: "GBX" }),
    sec("s4", "OLD", "Old Co", { active: false }),
    sec("s5", "MS", "Morgan Stanley", { exchange: "XNYS" }),
    sec("s6", "ACME", "Acme Microsoft Partners"),
  ],
  positions: [pos("s1", "MSFT", "10"), pos("s2", "AAPL", "0", { realisedPnl: "5" }), pos("s5", "MS", "3", { exchange: "XNYS" }), pos("s9", "OTHER", "1", { portfolioId: "pf2" })],
  trades: [
    trade("t1", { tradeDate: "2026-12-01", createdAt: "2026-12-01T09:00:00.000Z" }),
    trade("t2", { tradeDate: "2026-12-01", createdAt: "2026-12-01T10:00:00.000Z" }),
    trade("t3", { tradeDate: "2026-12-02", createdAt: "2026-12-02T08:00:00.000Z", securityId: "s2", symbol: "AAPL" }),
    trade("t4", { tradeDate: "2026-12-02", createdAt: "2026-12-02T08:00:00.000Z", status: "cancelled" }),
    trade("t5", { tradeDate: "2026-11-30", status: "amended" }),
    trade("x1", { portfolioId: "pf2" }),
  ],
  users: [
    { userId: "u1", username: "zoe", initials: "ZO", role: "view", active: true, version: 1 },
    { userId: "u2", username: "Bob", initials: "BO", role: "trade", active: true, version: 1 },
    { userId: "u3", username: "amy", initials: "AM", role: "admin", active: false, version: 1 },
  ],
});

async function ready(me = ME) {
  env.platform().onServer = () => json(data);
  await startLocalData(me);
  await syncNow();
  await dbPutMany("directory", [
    dirRow("NVDA", "NVIDIA Corporation"),
    dirRow("NV", "NV Energy"),
    dirRow("NVCR", "Novocure Limited"),
    dirRow("MSFT", "Microsoft Corp"),
    dirRow("SPY", "SPDR S&P 500 ETF Trust", { exchange: "ARCX", directoryId: "ARCX:SPY", assetClass: "etf" }),
    dirRow("GONE", "Gone Corp", { active: false }),
    dirRow("TSLA", "Tesla, Inc.", { directoryId: "XNAS:TSLA", cik: "0001318605" }),
  ]);
}

const ids = (rows: unknown) => (rows as { tradeId: string }[]).map((r) => r.tradeId);

describe("local routes", () => {
  beforeEach(async () => {
    await ready();
  });

  it("GET /api/portfolio is ordered by name", async () => {
    const rows = await api.get<{ portfolioId: string }[]>("/api/portfolio");
    expect(rows.map((r) => r.portfolioId)).toEqual(["pf2", "pf1"]);
    expect(env.platform().serverCalls.every((c) => c.path.startsWith("/api/sync"))).toBe(true);
  });

  it("positions hide closed ones unless all=1, sort by symbol and exchange, and drop portfolioId", async () => {
    const open = await api.get<Record<string, unknown>[]>("/api/portfolio/pf1/positions");
    expect(open.map((p) => p["symbol"])).toEqual(["MS", "MSFT"]);
    expect(open[0]).not.toHaveProperty("portfolioId");
    expect(open[0]).toMatchObject({ securityId: "s5", quantity: "3", avgCost: "1", realisedPnl: "0" });
    const all = await api.get<Record<string, unknown>[]>("/api/portfolio/pf1/positions?all=1");
    expect(all.map((p) => p["symbol"])).toEqual(["AAPL", "MS", "MSFT"]);
    await expect(api.get("/api/portfolio/nope/positions")).rejects.toMatchObject({ status: 404, code: "not_found", message: "No such portfolio." });
  });

  it("trades come newest first with every status, without portfolioId", async () => {
    const rows = await api.get<Record<string, unknown>[]>("/api/portfolio/pf1/trades");
    expect(ids(rows)).toEqual(["t4", "t3", "t2", "t1", "t5"]);
    expect(rows[0]).not.toHaveProperty("portfolioId");
  });

  it("trades filter by securityId, date and status, and reject bad values", async () => {
    expect(ids(await api.get("/api/portfolio/pf1/trades?securityId=s2"))).toEqual(["t3"]);
    expect(ids(await api.get("/api/portfolio/pf1/trades?date=2026-12-01"))).toEqual(["t2", "t1"]);
    expect(ids(await api.get("/api/portfolio/pf1/trades?status=cancelled"))).toEqual(["t4"]);
    expect(ids(await api.get("/api/portfolio/pf1/trades?status="))).toHaveLength(5);
    await expect(api.get("/api/portfolio/pf1/trades?date=2026-13-45")).rejects.toMatchObject({ status: 400, message: "date must be YYYY-MM-DD." });
    await expect(api.get("/api/portfolio/pf1/trades?status=open")).rejects.toMatchObject({ status: 400, message: "status must be proposed, booked, rejected, cancelled or amended." });
  });

  it("trades page with before and limit", async () => {
    const page1 = await api.get("/api/portfolio/pf1/trades?limit=2");
    expect(ids(page1)).toEqual(["t4", "t3"]);
    const page2 = await api.get("/api/portfolio/pf1/trades?limit=2&before=t3");
    expect(ids(page2)).toEqual(["t2", "t1"]);
    const page3 = await api.get("/api/portfolio/pf1/trades?limit=2&before=t1");
    expect(ids(page3)).toEqual(["t5"]);
    expect(ids(await api.get("/api/portfolio/pf1/trades?before=t5"))).toEqual([]);
    // A trade from another portfolio, or an unknown one, is a 400.
    for (const b of ["x1", "nope"]) {
      await expect(api.get(`/api/portfolio/pf1/trades?before=${b}`)).rejects.toMatchObject({ status: 400, code: "bad_request", message: "before is not a trade in this portfolio." });
    }
  });

  it("trade limit bounds: default 50, capped at 200, 400 below 1 or not a number", async () => {
    await expect(api.get("/api/portfolio/pf1/trades?limit=0")).rejects.toMatchObject({ status: 400, message: "limit must be a whole number from 1." });
    await expect(api.get("/api/portfolio/pf1/trades?limit=abc")).rejects.toMatchObject({ status: 400 });
    await expect(api.get("/api/portfolio/pf1/trades?limit=-1")).rejects.toMatchObject({ status: 400 });
    expect(await api.get<unknown[]>("/api/portfolio/pf1/trades?limit=9999")).toHaveLength(5);
    const many = Array.from({ length: 260 }, (_, i) => trade(`m${String(i).padStart(3, "0")}`, { portfolioId: "pf2", createdAt: `2026-12-01T10:${String(i % 60).padStart(2, "0")}:00.000Z` }));
    await dbPutMany("trades", many);
    expect(await api.get<unknown[]>("/api/portfolio/pf2/trades")).toHaveLength(50);
    expect(await api.get<unknown[]>("/api/portfolio/pf2/trades?limit=500")).toHaveLength(200);
  });

  it("GET /api/securities lists active rows by symbol, supports includeInactive, limit and offset", async () => {
    const list = await api.get<{ securityId: string }[]>("/api/securities");
    expect(list.map((s) => s.securityId)).toEqual(["s2", "s6", "s5", "s3", "s1"]);
    expect(list[0]).toMatchObject({ isin: null, active: true, version: 1 });
    expect((await api.get<unknown[]>("/api/securities?includeInactive=1")).length).toBe(6);
    expect((await api.get<{ securityId: string }[]>("/api/securities?limit=2&offset=1")).map((s) => s.securityId)).toEqual(["s6", "s5"]);
    await expect(api.get("/api/securities?offset=-1")).rejects.toMatchObject({ status: 400, message: "offset must be a whole number from 0." });
  });

  it("securities search: exact symbol, then shorter prefix, then name matches; summary shape; active only", async () => {
    const hits = await api.get<Record<string, unknown>[]>("/api/securities/search?q=ms");
    // Prefix: MS (exact), MSFT (XLON then XNAS, by exchange). Then name matches: Acme Microsoft Partners has no word starting "ms".
    expect(hits.map((h) => h["securityId"])).toEqual(["s5", "s3", "s1"]);
    expect(Object.keys(hits[0] as object).sort()).toEqual(["assetClass", "currency", "exchange", "name", "securityId", "symbol"]);
    const byName = await api.get<{ securityId: string }[]>("/api/securities/search?q=microsoft");
    expect(byName.map((h) => h.securityId)).toEqual(["s3", "s1", "s6"]);
    expect(await api.get("/api/securities/search?q=")).toEqual([]);
    expect(await api.get<unknown[]>("/api/securities/search?q=old")).toEqual([]);
    expect(await api.get<unknown[]>("/api/securities/search?q=microsoft&limit=1")).toHaveLength(1);
    expect(await api.get("/api/securities/search?q=%25_")).toEqual([]);
  });

  it("securities resolve: active first then exchange; EXCHANGE:SYMBOL prefix; 404 when none", async () => {
    const both = await api.get<{ securityId: string }[]>("/api/securities/resolve/msft");
    expect(both.map((s) => s.securityId)).toEqual(["s3", "s1"]);
    expect((await api.get<{ securityId: string }[]>("/api/securities/resolve/LSE:MSFT")).map((s) => s.securityId)).toEqual(["s3"]);
    expect((await api.get<{ securityId: string }[]>("/api/securities/resolve/NASDAQ%3Amsft")).map((s) => s.securityId)).toEqual(["s1"]);
    // Inactive rows are returned too, after active ones.
    expect((await api.get<{ active: boolean }[]>("/api/securities/resolve/OLD"))[0]?.active).toBe(false);
    await expect(api.get("/api/securities/resolve/NOPE")).rejects.toMatchObject({ status: 404, message: "No such security." });
    await expect(api.get("/api/securities/resolve/XNYS:MSFT")).rejects.toMatchObject({ status: 404 });
    await expect(api.get("/api/securities/resolve/XNAS:")).rejects.toMatchObject({ status: 404 });
    await expect(api.get(`/api/securities/resolve/${"A".repeat(21)}`)).rejects.toMatchObject({ status: 404 });
  });

  it("listings resolve: securities before directory, active first, source tagged", async () => {
    const found = await api.get<{ listingId: string; source: string; securityId: string | null }[]>("/api/listings/resolve/MSFT");
    expect(found.map((l) => [l.listingId, l.source])).toEqual([
      ["XLON:MSFT", "securities"],
      ["XNAS:MSFT", "securities"],
    ]);
    const nvda = await api.get<Record<string, unknown>[]>("/api/listings/resolve/nvda");
    expect(nvda).toEqual([{ listingId: "XNAS:NVDA", symbol: "NVDA", exchange: "XNAS", name: "NVIDIA Corporation", assetClass: "equity", currency: "USD", securityId: null, active: true, source: "directory" }]);
    await expect(api.get("/api/listings/resolve/NOPE")).rejects.toMatchObject({ status: 404, message: "No such listing." });
  });

  it("listing by id: URI-decoded, securities win, directory otherwise, 404 for junk", async () => {
    expect(await api.get("/api/listings/XNAS%3AMSFT")).toMatchObject({ securityId: "s1", source: "securities", name: "Microsoft Corporation" });
    expect(await api.get("/api/listings/ARCX:SPY")).toMatchObject({ securityId: null, source: "directory", assetClass: "etf" });
    for (const bad of ["XNAS%3ANOPE", "MSFT", "%3AMSFT"]) {
      await expect(api.get(`/api/listings/${bad}`)).rejects.toMatchObject({ status: 404, message: "No such listing." });
    }
  });

  it("directory search: exact, prefix by length, then name words; hit shape with securityId", async () => {
    const hits = await api.get<Record<string, unknown>[]>("/api/directory/search?q=nv");
    expect(hits.map((h) => h["directoryId"])).toEqual(["XNAS:NV", "XNAS:NVCR", "XNAS:NVDA"]);
    expect(hits[2]).toEqual({ directoryId: "XNAS:NVDA", symbol: "NVDA", exchange: "XNAS", name: "NVIDIA Corporation", assetClass: "equity", currency: "USD", securityId: null });
    // MSFT is also a fund security.
    expect((await api.get<{ securityId: string | null }[]>("/api/directory/search?q=msft"))[0]).toMatchObject({ directoryId: "XNAS:MSFT", securityId: "s1" });
    // Name search, case and punctuation insensitive. Inactive rows never show.
    expect((await api.get<{ symbol: string }[]>("/api/directory/search?q=tesla inc")).map((h) => h.symbol)).toEqual(["TSLA"]);
    expect((await api.get<{ assetClass: string }[]>("/api/directory/search?q=spdr"))[0]?.assetClass).toBe("etf");
    expect(await api.get<unknown[]>("/api/directory/search?q=gone")).toEqual([]);
    expect(await api.get("/api/directory/search?q=")).toEqual([]);
    expect(await api.get<unknown[]>("/api/directory/search?q=n&limit=2")).toHaveLength(2);
  });

  it("users: admin only, active first then username ignoring case", async () => {
    const res = await api.get<{ users: { userId: string }[] }>("/api/users");
    expect(res.users.map((u) => u.userId)).toEqual(["u2", "u1", "u3"]);
  });

  it("users: a non-admin gets the server's 403", async () => {
    await startLocalData({ ...ME, role: "trade" });
    const err = (await api.get("/api/users").catch((e: unknown) => e)) as ApiError;
    expect(err).toMatchObject({ status: 403, code: "forbidden", message: "Your role cannot do this. Needs admin." });
  });
});

describe("first sync", () => {
  it("handlers wait for the first sync before answering", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    env.platform().onServer = async () => {
      await gate;
      return json(data);
    };
    await startLocalData(ME);
    let answered = false;
    const p = api.get<unknown[]>("/api/portfolio").then((r) => {
      answered = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(answered).toBe(false);
    release();
    expect(await p).toHaveLength(2);
  });

  it("a never-synced device that cannot reach the server answers with the network error", async () => {
    env.platform().onServer = () => {
      throw new Error("down");
    };
    await startLocalData(ME);
    await expect(api.get("/api/portfolio")).rejects.toMatchObject({ status: 0, code: "network" });
  });

  it("shared reads trigger a throttled background sync and answer immediately from local data", async () => {
    await ready();
    const syncs = () => env.platform().serverCalls.filter((c) => c.path.startsWith("/api/sync")).length;
    const before = syncs();
    await api.get("/api/portfolio");
    await api.get("/api/securities");
    expect(syncs()).toBe(before); // inside the 15 s throttle
  });
});
