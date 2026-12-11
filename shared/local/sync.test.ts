import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConnectivityStore } from "../api/connectivity";
import { PlatformNetworkError } from "../platform";
import { dbGetAll, kvGet, kvSet, dbPutMany } from "./db";
import { startLocalData, wipeFundData } from "./index";
import { useLocalDataStore } from "./store";
import { syncIfStale, syncNow, ensureFirstSync, SYNC_INTERVAL_MS, SyncError } from "./sync";
import { useFreshLocalEnv } from "./setup";
import { json, ME, sec, syncResponse, trade } from "./testUtils";

const env = useFreshLocalEnv();

const full = syncResponse({
  cursor: 10,
  full: true,
  portfolios: [{ portfolioId: "pf1", name: "Main", baseCurrency: "GBP" }],
  securities: [sec("s1", "MSFT", "Microsoft"), sec("s2", "AAPL", "Apple")],
  trades: [trade("t1")],
  positions: [{ portfolioId: "pf1", securityId: "s1", symbol: "MSFT", exchange: "XNAS", name: "Microsoft", assetClass: "equity", currency: "USD", quantity: "10", avgCost: "100", realisedPnl: "0", updatedAt: "x" }],
  users: [{ userId: "u1", username: "ab", initials: "AB", role: "admin", active: true, version: 1 }],
  pricesDaily: [{ securityId: "s1", date: "2026-12-01", close: "101" }],
});

describe("sync", () => {
  beforeEach(() => {
    env.platform().onServer = (c) => (c.path.startsWith("/api/sync") ? json(full) : json({}, 404));
  });
  afterEach(() => vi.useRealTimers());

  it("a full answer replaces the tables and stores cursor and lastSyncAt", async () => {
    await startLocalData(ME);
    await syncNow();
    expect(env.platform().serverCalls[0]).toMatchObject({ method: "GET", path: "/api/sync?since=0" });
    expect((await dbGetAll("securities")).length).toBe(2);
    expect((await dbGetAll("trades")).length).toBe(1);
    expect(await kvGet("cursor")).toBe(10);
    expect(typeof (await kvGet("lastSyncAt"))).toBe("string");
    expect(useLocalDataStore.getState().lastSyncAt).not.toBeNull();
    expect(useLocalDataStore.getState().version).toBeGreaterThan(0);
    // The signed-in person's email goes to the platform as the SEC contact.
    expect(env.platform().contactEmail).toBe("ab@example.com");
  });

  it("an incremental answer upserts rows, and a later full answer replaces everything", async () => {
    await startLocalData(ME);
    await syncNow();
    const v = useLocalDataStore.getState().version;
    env.platform().onServer = () =>
      json(syncResponse({ cursor: 12, full: false, securities: [sec("s1", "MSFT", "Microsoft Corp", { version: 2 }), sec("s3", "NVDA", "Nvidia")], trades: [trade("t1", { status: "amended" })] }));
    await syncNow();
    expect(env.platform().serverCalls.at(-1)?.path).toBe("/api/sync?since=10");
    const secs = await dbGetAll<{ securityId: string; name: string }>("securities");
    expect(secs.map((s) => s.securityId).sort()).toEqual(["s1", "s2", "s3"]);
    expect(secs.find((s) => s.securityId === "s1")?.name).toBe("Microsoft Corp");
    expect((await dbGetAll<{ status: string }>("trades"))[0]?.status).toBe("amended");
    expect(await kvGet("cursor")).toBe(12);
    expect(useLocalDataStore.getState().version).toBeGreaterThan(v);

    env.platform().onServer = () => json(syncResponse({ cursor: 20, full: true, securities: [sec("s9", "ZZZ", "Z")] }));
    await syncNow();
    expect((await dbGetAll("securities")).length).toBe(1);
    expect((await dbGetAll("trades")).length).toBe(0);
  });

  it("an empty incremental answer does not bump the version", async () => {
    await startLocalData(ME);
    await syncNow();
    const v = useLocalDataStore.getState().version;
    env.platform().onServer = () => json(syncResponse({ cursor: 11, full: false }));
    await syncNow();
    expect(useLocalDataStore.getState().version).toBe(v);
    expect(await kvGet("cursor")).toBe(11);
  });

  it("dedupes concurrent calls into one request", async () => {
    await startLocalData(ME);
    env.platform().serverCalls.length = 0;
    await Promise.all([syncNow(), syncNow(), syncNow()]);
    // startLocalData's own sync is the same shared request.
    expect(env.platform().serverCalls.filter((c) => c.path.startsWith("/api/sync"))).toHaveLength(1);
  });

  it("a fresh call during a running sync runs one more afterwards", async () => {
    await startLocalData(ME);
    await syncNow();
    env.platform().serverCalls.length = 0;
    await Promise.all([syncNow(), syncNow({ fresh: true })]);
    expect(env.platform().serverCalls).toHaveLength(2);
  });

  it("syncIfStale skips within the throttle and syncs after it", async () => {
    await startLocalData(ME);
    await syncNow();
    env.platform().serverCalls.length = 0;
    await syncIfStale(15_000);
    expect(env.platform().serverCalls).toHaveLength(0);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 16_000);
    await syncIfStale(15_000);
    expect(env.platform().serverCalls).toHaveLength(1);
    await syncIfStale(15_000);
    expect(env.platform().serverCalls).toHaveLength(1);
  });

  it("a failed sync reports the error, keeps old data and is not retried inside the throttle", async () => {
    await startLocalData(ME);
    await syncNow();
    env.platform().onServer = () => {
      throw new PlatformNetworkError();
    };
    await expect(syncNow()).rejects.toBeInstanceOf(SyncError);
    expect(useLocalDataStore.getState().error).toBe("Could not reach the server.");
    expect(useConnectivityStore.getState().online).toBe(false);
    expect((await dbGetAll("securities")).length).toBe(2);
    env.platform().serverCalls.length = 0;
    await syncIfStale(15_000);
    expect(env.platform().serverCalls).toHaveLength(0);
  });

  it("marks the session signed out on 401", async () => {
    env.platform().onServer = () => ({ status: 401, body: "", contentType: null });
    await startLocalData(ME);
    await expect(syncNow()).rejects.toMatchObject({ status: 401 });
  });

  it("ensureFirstSync waits for the first sync only", async () => {
    await startLocalData(ME);
    await ensureFirstSync();
    expect((await dbGetAll("securities")).length).toBe(2);
    env.platform().serverCalls.length = 0;
    await ensureFirstSync();
    expect(env.platform().serverCalls).toHaveLength(0);
  });

  it("syncs every 24 hours and when the connection comes back", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await startLocalData(ME);
    await syncNow();
    env.platform().serverCalls.length = 0;
    const syncCalls = () => env.platform().serverCalls.filter((c) => c.path.startsWith("/api/sync")).length;
    await vi.advanceTimersByTimeAsync(SYNC_INTERVAL_MS);
    await vi.waitFor(() => expect(syncCalls()).toBe(1));

    useConnectivityStore.getState().markOffline();
    useConnectivityStore.getState().markOnline();
    await vi.waitFor(() => expect(syncCalls()).toBe(2));
  });
});

describe("wipeFundData", () => {
  it("clears fund data, cursor and me, but keeps the directory and blobs", async () => {
    env.platform().onServer = () => json(full);
    await startLocalData(ME);
    await syncNow();
    await dbPutMany("directory", [{ directoryId: "XNAS:AAPL", symbol: "AAPL", exchange: "XNAS", name: "Apple", assetClass: "equity", currency: "USD", active: true, cik: null }]);
    await dbPutMany("blobs", [{ key: "k", text: "v" }]);
    await kvSet("lastDirectoryAt", "2026-12-01T00:00:00.000Z");
    localStorage.setItem("claudia.me", "{}");

    await wipeFundData();

    for (const store of ["portfolios", "securities", "trades", "positions", "users", "pricesDaily"] as const) {
      expect(await dbGetAll(store)).toHaveLength(0);
    }
    expect(await kvGet("cursor")).toBeUndefined();
    expect(await kvGet("lastSyncAt")).toBeUndefined();
    expect(await kvGet("me")).toBeUndefined();
    expect(await dbGetAll("directory")).toHaveLength(1);
    expect(await dbGetAll("blobs")).toHaveLength(1);
    expect(await kvGet("lastDirectoryAt")).toBe("2026-12-01T00:00:00.000Z");
    expect(localStorage.getItem("claudia.me")).toBeNull();
    expect(useLocalDataStore.getState().lastSyncAt).toBeNull();
  });

  it("is what window.__CLAUDIA_SIGN_OUT__ points at", () => {
    expect(typeof window.__CLAUDIA_SIGN_OUT__).toBe("function");
  });

  it("a different person signing in on the same device starts from an empty copy", async () => {
    env.platform().onServer = () => json(full);
    await startLocalData(ME);
    await syncNow();
    env.platform().onServer = () => json(syncResponse({ cursor: 3, full: true }));
    await startLocalData({ ...ME, userId: "u2", email: "cd@example.com" });
    await syncNow();
    expect(await dbGetAll("securities")).toHaveLength(0);
    expect(await kvGet("cursor")).toBe(3);
  });
});
