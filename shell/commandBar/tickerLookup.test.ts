import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearTickerCache, lookupTicker, MISS_TTL_MS, suggestTickers } from "./tickerLookup";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const notFound = () => json({ error: { code: "not_found", message: "No such security." } }, 404);
const sec = (symbol: string, exchange: string, active = true) => ({ symbol, exchange, active });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  clearTickerCache();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("lookupTicker", () => {
  it("returns the display symbol from /api/listings/resolve", async () => {
    fetchMock.mockResolvedValue(json([sec("MSFT", "XNAS")]));
    expect(await lookupTicker("msft")).toBe("MSFT");
    expect(fetchMock).toHaveBeenCalledWith("/api/listings/resolve/MSFT", expect.objectContaining({ method: "GET" }));
  });

  it("encodes EXCHANGE:SYMBOL and returns the bare symbol", async () => {
    fetchMock.mockResolvedValue(json([sec("MSFT", "XNAS")]));
    expect(await lookupTicker("NASDAQ:MSFT")).toBe("MSFT");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/listings/resolve/NASDAQ%3AMSFT");
  });

  it("takes the first active match when several exchanges list the symbol", async () => {
    fetchMock.mockResolvedValue(json([sec("VOD", "XLON", false), sec("VOD", "XNAS", true)]));
    expect(await lookupTicker("VOD")).toBe("VOD");
    fetchMock.mockResolvedValue(json([sec("OLD", "XLON", false)]));
    expect(await lookupTicker("OLD")).toBeNull();
  });

  it("caches hits for the session", async () => {
    fetchMock.mockResolvedValue(json([sec("MSFT", "XNAS")]));
    await lookupTicker("MSFT");
    vi.useFakeTimers();
    vi.advanceTimersByTime(24 * 3600_000);
    expect(await lookupTicker("msft")).toBe("MSFT");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("caches misses for 60 s, then asks again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    fetchMock.mockImplementation(() => Promise.resolve(notFound()));
    expect(await lookupTicker("NOPE")).toBeNull();
    expect(await lookupTicker("NOPE")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(MISS_TTL_MS - 1);
    await lookupTicker("NOPE");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2);
    await lookupTicker("NOPE");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not cache failures other than 404", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(json([sec("MSFT", "XNAS")]));
    expect(await lookupTicker("MSFT")).toBeNull();
    expect(await lookupTicker("MSFT")).toBe("MSFT");
    fetchMock.mockResolvedValueOnce(json({ error: { code: "internal", message: "x" } }, 500));
    expect(await lookupTicker("AAA")).toBeNull();
    fetchMock.mockResolvedValueOnce(json([sec("AAA", "XNAS")]));
    expect(await lookupTicker("AAA")).toBe("AAA");
  });

  it("shares one request between simultaneous lookups of the same word", async () => {
    fetchMock.mockResolvedValue(json([sec("MSFT", "XNAS")]));
    const [a, b] = await Promise.all([lookupTicker("MSFT"), lookupTicker("msft")]);
    expect([a, b]).toEqual(["MSFT", "MSFT"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not call the server for words that cannot be tickers", async () => {
    expect(await lookupTicker("")).toBeNull();
    expect(await lookupTicker("   ")).toBeNull();
    expect(await lookupTicker("exp=Jan27")).toBeNull();
    expect(await lookupTicker("X".repeat(41))).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("suggestTickers", () => {
  const hit = (symbol: string, exchange: string, name: string) => ({
    securityId: `${symbol}${exchange}`, symbol, exchange, name, assetClass: "equity", currency: "USD",
  });
  const dirHit = (symbol: string, exchange: string, name: string) => ({
    directoryId: `${exchange}:${symbol}`, symbol, exchange, name, assetClass: "equity", currency: "USD", securityId: null,
  });
  /** Route fetches by URL: own securities and the directory. */
  const route = (own: unknown, dir: unknown) =>
    fetchMock.mockImplementation((url: string) => {
      const v = url.startsWith("/api/directory/") ? dir : own;
      return v instanceof Error ? Promise.reject(v) : Promise.resolve(json(v));
    });

  it("calls both searches and puts own securities first", async () => {
    route([hit("MSFT", "XNAS", "Microsoft Corporation")], [dirHit("MSFA", "XNAS", "Msf Acquisition")]);
    expect(await suggestTickers("ms f")).toEqual([
      { symbol: "MSFT", name: "Microsoft Corporation", exchange: "XNAS" },
      { symbol: "MSFA", name: "Msf Acquisition", exchange: "XNAS" },
    ]);
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).toContain("/api/securities/search?q=ms%20f&limit=10");
    expect(urls).toContain("/api/directory/search?q=ms%20f&limit=10");
  });

  it("keeps one suggestion per symbol across both sources", async () => {
    route(
      [hit("VOD", "XLON", "Vodafone Group Plc"), hit("VOD", "XNAS", "Vodafone ADR")],
      [dirHit("VOD", "XNAS", "Vodafone Directory")],
    );
    expect(await suggestTickers("vod")).toEqual([{ symbol: "VOD", name: "Vodafone Group Plc", exchange: "XLON" }]);
  });

  it("caps at 10", async () => {
    route(
      Array.from({ length: 6 }, (_, i) => hit(`A${i}`, "XNAS", "a")),
      Array.from({ length: 10 }, (_, i) => dirHit(`B${i}`, "XNAS", "b")),
    );
    const out = await suggestTickers("x");
    expect(out).toHaveLength(10);
    expect(out[6]?.symbol).toBe("B0");
  });

  it("still returns one source when the other fails", async () => {
    route(new TypeError("offline"), [dirHit("NVDA", "XNAS", "NVIDIA")]);
    expect(await suggestTickers("nv")).toEqual([{ symbol: "NVDA", name: "NVIDIA", exchange: "XNAS" }]);
    route([hit("MSFT", "XNAS", "Microsoft")], new TypeError("offline"));
    expect(await suggestTickers("ms")).toEqual([{ symbol: "MSFT", name: "Microsoft", exchange: "XNAS" }]);
  });

  it("gives nothing for empty text without calling, and nothing when both fail", async () => {
    expect(await suggestTickers(" ")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRejectedValue(new TypeError("offline"));
    expect(await suggestTickers("ms")).toEqual([]);
    fetchMock.mockResolvedValue(json({ error: { code: "internal", message: "x" } }, 500));
    expect(await suggestTickers("ms")).toEqual([]);
  });
});
