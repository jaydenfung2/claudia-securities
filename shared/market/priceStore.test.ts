import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockFetch, type Call } from "@shared/testing/mockFetch";
import { registerPriceIds, resetPriceStore, usePriceStore } from "./priceStore";

const quote = (price: string) => ({ price, previousClose: null, currency: "USD", asOf: "2026-12-10T10:00:00Z", source: "twelvedata", marketOpen: true, stale: false });
const response = (ids: string[], price = "10") => ({
  base: "GBP",
  quotes: Object.fromEntries(ids.map((id) => [id, quote(price)])),
  missing: {},
  fx: { GBP: { rate: "1", asOf: "2026-12-10T10:00:00Z", source: "fixed", stale: false } },
  budget: { usedToday: 1, dailyLimit: 800, noKey: false },
});
const quoteCalls = (calls: { path: string }[]) => calls.filter((c) => c.path.startsWith("/api/market/quotes"));

beforeEach(() => {
  vi.useFakeTimers();
  resetPriceStore();
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
});
afterEach(() => {
  resetPriceStore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("price store", () => {
  it("sends one sorted request for the union of two windows after the debounce", async () => {
    const { calls } = mockFetch([["GET /api/market/quotes", (c: Call) => ({ body: response(new URL(c.path, "http://x").searchParams.get("ids")!.split(",")) })]]);
    registerPriceIds(["s2", "s1"]);
    registerPriceIds(["s3", "s1"]);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(300);
    expect(quoteCalls(calls).map((c) => c.path)).toEqual(["/api/market/quotes?ids=s1,s2,s3&base=GBP"]);
    expect(usePriceStore.getState().quotes["s3"]?.price).toBe("10");
    expect(usePriceStore.getState().fx["GBP"]?.rate).toBe("1");
    expect(usePriceStore.getState().fetchedAt["s1"]).toBeTruthy();
  });

  it("splits more than 100 ids into chunks", async () => {
    const { calls } = mockFetch([["GET /api/market/quotes", (c: Call) => ({ body: response(new URL(c.path, "http://x").searchParams.get("ids")!.split(",")) })]]);
    registerPriceIds(Array.from({ length: 150 }, (_, i) => `s${String(i).padStart(3, "0")}`));
    await vi.advanceTimersByTimeAsync(300);
    expect(quoteCalls(calls)).toHaveLength(2);
  });

  it("drops an id when its last window unregisters, and stops polling at zero", async () => {
    const { calls } = mockFetch([["GET /api/market/quotes", () => ({ body: response(["s1"]) })]]);
    const a = registerPriceIds(["s1", "s2"]);
    const b = registerPriceIds(["s2"]);
    await vi.advanceTimersByTimeAsync(300);
    a();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(quoteCalls(calls).at(-1)?.path).toBe("/api/market/quotes?ids=s2&base=GBP");
    b();
    const n = quoteCalls(calls).length;
    await vi.advanceTimersByTimeAsync(180_000);
    expect(quoteCalls(calls)).toHaveLength(n);
  });

  it("polls every 60 seconds", async () => {
    const { calls } = mockFetch([["GET /api/market/quotes", () => ({ body: response(["s1"]) })]]);
    registerPriceIds(["s1"]);
    await vi.advanceTimersByTimeAsync(300);
    expect(quoteCalls(calls)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(quoteCalls(calls)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(quoteCalls(calls)).toHaveLength(3);
  });

  it("pauses while the page is hidden and refreshes when it is visible again", async () => {
    const { calls } = mockFetch([["GET /api/market/quotes", () => ({ body: response(["s1"]) })]]);
    registerPriceIds(["s1"]);
    await vi.advanceTimersByTimeAsync(300);
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(180_000);
    expect(quoteCalls(calls)).toHaveLength(1);
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(quoteCalls(calls)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(quoteCalls(calls)).toHaveLength(3);
  });

  it("keeps the last data when a poll fails and records the error", async () => {
    let fail = false;
    mockFetch([
      ["GET /api/market/quotes", () => (fail ? { status: 502, body: { error: { code: "provider", message: "Provider down." } } } : { body: response(["s1"], "42") })],
    ]);
    registerPriceIds(["s1"]);
    await vi.advanceTimersByTimeAsync(300);
    expect(usePriceStore.getState().error).toBeNull();
    fail = true;
    await vi.advanceTimersByTimeAsync(60_000);
    const s = usePriceStore.getState();
    expect(s.quotes["s1"]?.price).toBe("42");
    expect(s.error?.message).toBe("Provider down.");
    fail = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(usePriceStore.getState().error).toBeNull();
  });
});
