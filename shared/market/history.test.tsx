// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryResponse } from "@shared/api";
import { resetHistoryCache, useHistory } from "./history";
import { useListing } from "./listing";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const hist = (over: Partial<HistoryResponse> = {}): HistoryResponse => ({
  listingId: "XNAS:NVDA", currency: "USD", bars: [], source: "twelvedata", fetchedAt: null, stale: false,
  reason: null, retryAfterSeconds: null, ...over,
});

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  resetHistoryCache();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useHistory", () => {
  it("fetches once and serves the cache on remount", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json(hist())));
    const a = renderHook(() => useHistory("XNAS:NVDA"));
    await waitFor(() => expect(a.result.current.data).not.toBeNull());
    a.unmount();
    const b = renderHook(() => useHistory("XNAS:NVDA"));
    expect(b.result.current.data).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries once after retryAfterSeconds on a budget answer", async () => {
    fetchMock
      .mockImplementationOnce(() => Promise.resolve(json(hist({ reason: "budget", retryAfterSeconds: 2 }))))
      .mockImplementation(() => Promise.resolve(json(hist())));
    const { result } = renderHook(() => useHistory("XNAS:NVDA"));
    await waitFor(() => expect(result.current.data?.reason).toBe("budget"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 4000 });
    await waitFor(() => expect(result.current.data?.reason).toBeNull());
  });

  it("does nothing for a null id", () => {
    const { result } = renderHook(() => useHistory(null));
    expect(result.current.data).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("useListing", () => {
  const l = (id: string, active: boolean) => ({
    listingId: id, symbol: "X", exchange: id.split(":")[0], name: "x", assetClass: "equity", currency: "USD",
    securityId: null, active, source: "directory",
  });
  it("picks first active, honours choose, flags unknown on 404", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json([l("XNYS:X", false), l("XNAS:X", true)])));
    const { result } = renderHook(() => useListing("X"));
    await waitFor(() => expect(result.current.listing?.listingId).toBe("XNAS:X"));
    act(() => result.current.choose("XNYS:X"));
    expect(result.current.listing?.listingId).toBe("XNYS:X");
    expect(result.current.unknown).toBe(false);

    fetchMock.mockImplementation(() => Promise.resolve(json({ error: { code: "not_found", message: "no" } }, 404)));
    const u = renderHook(() => useListing("ZZZZ"));
    await waitFor(() => expect(u.result.current.unknown).toBe(true));
    expect(u.result.current.listing).toBeNull();
  });
});
