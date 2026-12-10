// @vitest-environment node
import { describe, expect, it } from "vitest";
import { TwelveDataProvider } from "./twelvedata";
import { ProviderError } from "./types";

const KEY = "SECRET-KEY-123";
const NOW = new Date("2026-12-10T12:00:00Z");

function make(handler: (url: URL) => unknown | Response) {
  const calls: URL[] = [];
  const fetchFn = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push(url);
    const out = handler(url);
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 });
  }) as typeof fetch;
  return { calls, provider: new TwelveDataProvider({ apiKey: KEY, fetch: fetchFn, now: () => NOW }) };
}

const quote = (symbol: string, close: string, extra: Record<string, unknown> = {}) => ({
  symbol,
  name: symbol,
  exchange: "NASDAQ",
  currency: "USD",
  datetime: "2026-12-09",
  timestamp: 1700000000,
  close,
  previous_close: "100.5",
  is_market_open: true,
  ...extra,
});

describe("quotes", () => {
  it("parses a single-symbol answer (the object itself)", async () => {
    const { provider, calls } = make(() => quote("AAPL", "148.85001"));
    const r = await provider.quotes([{ key: "a", symbol: "AAPL", mic: "XNAS", currency: "USD" }]);
    expect(r.credits).toBe(1);
    expect(r.results.get("a")).toEqual({
      price: "148.85001",
      previousClose: "100.5",
      currency: "USD",
      asOf: "2023-11-14T22:13:20.000Z",
      marketOpen: true,
    });
    expect(calls[0]?.searchParams.get("symbol")).toBe("AAPL");
    expect(calls[0]?.searchParams.get("apikey")).toBe(KEY);
  });

  it("parses a multi-symbol answer keyed by the requested string, with a per-symbol error", async () => {
    const { provider, calls } = make(() => ({
      AAPL: quote("AAPL", "1.5"),
      NOPE: { code: 404, message: "symbol missing", status: "error" },
    }));
    const r = await provider.quotes([
      { key: "a", symbol: "AAPL", mic: "XNAS", currency: "USD" },
      { key: "n", symbol: "NOPE", mic: "XNYS", currency: "USD" },
    ]);
    expect(calls[0]?.searchParams.get("symbol")).toBe("AAPL,NOPE");
    expect(r.credits).toBe(2);
    expect(r.results.get("a")).toMatchObject({ price: "1.5" });
    const bad = r.results.get("n");
    expect(bad).toBeInstanceOf(ProviderError);
    expect((bad as ProviderError).kind).toBe("not_found");
  });

  it("falls back to the symbol field when a key does not match", async () => {
    const { provider } = make(() => ({ first: quote("AAPL", "2"), second: quote("MSFT", "3") }));
    const r = await provider.quotes([
      { key: "a", symbol: "AAPL", mic: "XNAS", currency: "USD" },
      { key: "m", symbol: "MSFT", mic: "XNAS", currency: "USD" },
    ]);
    expect(r.results.get("a")).toMatchObject({ price: "2" });
    expect(r.results.get("m")).toMatchObject({ price: "3" });
  });

  it("uses SYMBOL:LSE for XLON and normalises GBp to GBX", async () => {
    const { provider, calls } = make(() => quote("VOD", "72.5", { currency: "GBp", exchange: "LSE", is_market_open: false }));
    const r = await provider.quotes([{ key: "v", symbol: "VOD", mic: "XLON", currency: "GBX" }]);
    expect(calls[0]?.searchParams.get("symbol")).toBe("VOD:LSE");
    expect(r.results.get("v")).toMatchObject({ price: "72.5", currency: "GBX", marketOpen: false });
  });

  it("converts pounds to pence when a GBX security is quoted in GBP", async () => {
    const { provider } = make(() => quote("VOD", "0.725", { currency: "GBP", previous_close: "0.7" }));
    const r = await provider.quotes([{ key: "v", symbol: "VOD", mic: "XLON", currency: "GBX" }]);
    expect(r.results.get("v")).toMatchObject({ price: "72.5", previousClose: "70", currency: "GBX" });
  });

  it("does not call for an exchange it cannot name", async () => {
    const { provider, calls } = make(() => quote("X", "1"));
    const r = await provider.quotes([{ key: "x", symbol: "SAP", mic: "XETR", currency: "EUR" }]);
    expect(calls).toHaveLength(0);
    expect(r.credits).toBe(0);
    expect(r.results.get("x")).toBeInstanceOf(ProviderError);
  });

  it("throws rate_limited on a 200 body with code 429, and on HTTP 429", async () => {
    const a = make(() => ({ code: 429, message: "too many", status: "error" }));
    await expect(a.provider.quotes([{ key: "a", symbol: "A", mic: "XNYS", currency: "USD" }])).rejects.toMatchObject({ kind: "rate_limited" });
    const b = make(() => new Response("{}", { status: 429 }));
    await expect(b.provider.quotes([{ key: "a", symbol: "A", mic: "XNYS", currency: "USD" }])).rejects.toMatchObject({ kind: "rate_limited" });
  });

  it("treats a single-symbol 404 as a per-symbol error", async () => {
    const { provider } = make(() => ({ code: 404, message: "nope", status: "error" }));
    const r = await provider.quotes([{ key: "a", symbol: "ZZZZ", mic: "XNYS", currency: "USD" }]);
    expect((r.results.get("a") as ProviderError).kind).toBe("not_found");
  });

  it("never puts the key in thrown messages", async () => {
    const cases: (() => unknown)[] = [
      () => {
        throw new Error(`connect failed https://api.twelvedata.com/quote?apikey=${KEY}`);
      },
      () => ({ code: 401, message: `bad apikey ${KEY}`, status: "error" }),
      () => ({ code: 500, message: `oops ${KEY}`, status: "error" }),
      () => new Response(`not json ${KEY}`, { status: 502 }),
    ];
    for (const h of cases) {
      const { provider } = make(h as never);
      const err = await provider.quotes([{ key: "a", symbol: "A", mic: "XNYS", currency: "USD" }]).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderError);
      expect(JSON.stringify([(err as Error).message, (err as Error).stack])).not.toContain(KEY);
    }
  });
});

describe("fx", () => {
  it("parses a numeric rate for one pair and a keyed answer for several", async () => {
    const one = make(() => ({ symbol: "USD/GBP", rate: 0.79123, timestamp: 1700000000 }));
    const r1 = await one.provider.fx([{ key: "USD", from: "USD", to: "GBP" }]);
    expect(r1.results.get("USD")).toEqual({ rate: "0.79123", asOf: "2023-11-14T22:13:20.000Z" });
    expect(one.calls[0]?.searchParams.get("symbol")).toBe("USD/GBP");

    const many = make(() => ({
      "USD/GBP": { symbol: "USD/GBP", rate: 0.8, timestamp: 1700000000 },
      "EUR/GBP": { code: 400, message: "bad", status: "error" },
    }));
    const r2 = await many.provider.fx([
      { key: "USD", from: "USD", to: "GBP" },
      { key: "EUR", from: "EUR", to: "GBP" },
    ]);
    expect(r2.credits).toBe(2);
    expect(r2.results.get("USD")).toMatchObject({ rate: "0.8" });
    expect(r2.results.get("EUR")).toBeInstanceOf(ProviderError);
  });
});

describe("search", () => {
  const row = (o: Record<string, unknown>) => ({
    symbol: "aa",
    instrument_name: "Alcoa Corp",
    exchange: "NYSE",
    mic_code: "XNYS",
    instrument_type: "Common Stock",
    country: "United States",
    currency: "USD",
    ...o,
  });

  it("maps, filters, dedupes and uppercases", async () => {
    const { provider, calls } = make(() => ({
      status: "ok",
      data: [
        row({}),
        row({}), // duplicate
        row({ symbol: "VOD", instrument_name: "Vodafone", exchange: "LSE", mic_code: "XLON", currency: "GBp", country: "United Kingdom" }),
        row({ symbol: "SPY", instrument_type: "ETF", mic_code: "ARCX", exchange: "NYSE" }),
        row({ symbol: "WARR", instrument_type: "Warrant" }),
        row({ symbol: "SAP", mic_code: "XETR", exchange: "XETR", currency: "EUR" }),
        row({ symbol: "OTC", mic_code: "OTCM" }),
      ],
    }));
    const r = await provider.search("aa");
    expect(calls[0]?.pathname).toBe("/symbol_search");
    expect(calls[0]?.searchParams.get("outputsize")).toBe("30");
    expect(r.credits).toBe(1);
    expect(r.matches).toEqual([
      { symbol: "AA", name: "Alcoa Corp", exchange: "XNYS", currency: "USD", assetClass: "equity", country: "United States", livePrices: true },
      { symbol: "VOD", name: "Vodafone", exchange: "XLON", currency: "GBX", assetClass: "equity", country: "United Kingdom", livePrices: false },
      { symbol: "SPY", name: "Alcoa Corp", exchange: "ARCX", currency: "USD", assetClass: "etf", country: "United States", livePrices: true },
    ]);
  });

  it("stores Nasdaq segment MICs (XNGS, XNMS, XNCM) as XNAS with live prices", async () => {
    const { provider } = make(() => ({
      status: "ok",
      data: [
        row({ symbol: "AAPL", instrument_name: "Apple Inc", exchange: "NASDAQ", mic_code: "XNGS" }),
        row({ symbol: "AAPL", instrument_name: "Apple Inc", exchange: "NASDAQ", mic_code: "XNAS" }), // same listing
        row({ symbol: "MID", exchange: "NASDAQ", mic_code: "XNMS" }),
        row({ symbol: "SML", exchange: "NASDAQ", mic_code: "XNCM" }),
      ],
    }));
    const r = await provider.search("aapl");
    expect(r.matches.map((m) => [m.symbol, m.exchange, m.livePrices])).toEqual([
      ["AAPL", "XNAS", true],
      ["MID", "XNAS", true],
      ["SML", "XNAS", true],
    ]);
  });

  it("returns at most 25", async () => {
    const { provider } = make(() => ({ data: Array.from({ length: 30 }, (_, i) => row({ symbol: `S${i}` })) }));
    expect((await provider.search("s")).matches).toHaveLength(25);
  });

  it("throws on an error body", async () => {
    const { provider } = make(() => ({ code: 429, message: "slow", status: "error" }));
    await expect(provider.search("aa")).rejects.toMatchObject({ kind: "rate_limited" });
  });
});
