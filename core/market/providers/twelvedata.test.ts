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

describe("quote detail", () => {
  const req = { key: "a", symbol: "AAPL", mic: "XNAS", currency: "USD" };
  it("parses open, high, low, volumes and the 52-week range, nulling bad values", async () => {
    const { provider } = make(() =>
      quote("AAPL", "10", { open: "9.5", high: "10.5", low: "bad", volume: "12345", average_volume: "-1", fifty_two_week: { low: "5", high: "12" } }),
    );
    const r = (await provider.quotes([req])).results.get("a") as { detail: unknown };
    expect(r.detail).toEqual({ open: "9.5", high: "10.5", low: null, volume: "12345", averageVolume: null, week52Low: "5", week52High: "12" });
  });

  it("converts price fields to pence with the GBP price, not volumes", async () => {
    const { provider } = make(() =>
      quote("VOD:LSE", "0.7", { currency: "GBP", open: "0.69", high: "0.71", low: "0.68", volume: "500", fifty_two_week: { low: "0.5", high: "0.9" } }),
    );
    const r = (await provider.quotes([{ key: "v", symbol: "VOD", mic: "XLON", currency: "GBX" }])).results.get("v") as unknown as { price: string; detail: Record<string, string> };
    expect(r.price).toBe("70");
    expect(r.detail).toMatchObject({ open: "69", high: "71", low: "68", volume: "500", week52Low: "50", week52High: "90" });
  });
});

describe("dailyHistory", () => {
  const body = (currency: string, rows: Record<string, unknown>[]) => ({ meta: { symbol: "X", currency }, values: rows, status: "ok" });
  it("parses bars oldest first, skipping bad closes, and sends the right params", async () => {
    const { provider, calls } = make(() =>
      body("USD", [
        { datetime: "2026-12-09", open: "2", high: "3", low: "1", close: "2.5", volume: "10" },
        { datetime: "2026-12-08", open: "1", high: "2", low: "1", close: "1.5" },
        { datetime: "2026-12-07", open: "1", high: "2", low: "1", close: "0" },
        { datetime: "2026-12-06", open: "1", high: "2", low: "1", close: "x" },
      ]),
    );
    const r = await provider.dailyHistory({ symbol: "AAPL", mic: "XNAS", currency: "USD" });
    expect(r.credits).toBe(1);
    expect(r.value).toEqual({
      currency: "USD",
      bars: [
        { date: "2026-12-08", open: 1, high: 2, low: 1, close: 1.5, volume: null },
        { date: "2026-12-09", open: 2, high: 3, low: 1, close: 2.5, volume: 10 },
      ],
    });
    const q = calls[0]?.searchParams;
    expect(calls[0]?.pathname).toBe("/time_series");
    expect([q?.get("symbol"), q?.get("interval"), q?.get("outputsize"), q?.get("order")]).toEqual(["AAPL", "1day", "5000", "asc"]);
  });

  it("converts GBP to GBX for a GBX security", async () => {
    const { provider, calls } = make(() => body("GBP", [{ datetime: "2026-12-09", open: "0.7", high: "0.72", low: "0.69", close: "0.71", volume: "5" }]));
    const r = await provider.dailyHistory({ symbol: "VOD", mic: "XLON", currency: "GBX" });
    expect(r.value.currency).toBe("GBX");
    expect(r.value.bars[0]).toEqual({ date: "2026-12-09", open: 70, high: 72, low: 69, close: 71, volume: 5 });
    expect(calls[0]?.searchParams.get("symbol")).toBe("VOD:LSE");
  });

  it("throws not_found for an unknown exchange and not_found for a provider 404", async () => {
    const { provider } = make(() => ({ code: 404, status: "error", message: "x" }));
    await expect(provider.dailyHistory({ symbol: "A", mic: "XZZZ", currency: "USD" })).rejects.toMatchObject({ kind: "not_found" });
    await expect(provider.dailyHistory({ symbol: "A", mic: "XNAS", currency: "USD" })).rejects.toMatchObject({ kind: "not_found" });
  });

  it("maps 429 to rate_limited without leaking the key", async () => {
    const { provider } = make(() => new Response("{}", { status: 429 }));
    const e = await provider.dailyHistory({ symbol: "A", mic: "XNAS", currency: "USD" }).catch((x) => x as Error);
    expect(e).toMatchObject({ kind: "rate_limited" });
    expect((e as Error).message).not.toContain(KEY);
  });
});

describe("fxHistory and logo", () => {
  it("reads an FX series with null volume and the quote currency", async () => {
    const { provider, calls } = make(() => ({
      meta: { symbol: "GBP/USD", currency: "USD" },
      values: [{ datetime: "2026-12-09", open: "1.2", high: "1.3", low: "1.1", close: "1.25" }],
    }));
    const r = await provider.fxHistory("GBP", "USD");
    expect(r.value).toEqual({ currency: "USD", bars: [{ date: "2026-12-09", open: 1.2, high: 1.3, low: 1.1, close: 1.25, volume: null }] });
    expect(calls[0]?.searchParams.get("symbol")).toBe("GBP/USD");
  });

  it("returns the logo url or null", async () => {
    const a = make(() => ({ meta: { symbol: "AAPL" }, url: "https://x.example/a.png" }));
    expect(await a.provider.logo({ symbol: "AAPL", mic: "XNAS" })).toEqual({ value: "https://x.example/a.png", credits: 1 });
    expect(a.calls[0]?.pathname).toBe("/logo");
    const b = make(() => ({ meta: { symbol: "AAPL" }, url: "" }));
    expect((await b.provider.logo({ symbol: "AAPL", mic: "XNAS" })).value).toBeNull();
  });
});
