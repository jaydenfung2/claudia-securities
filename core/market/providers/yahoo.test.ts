import { describe, expect, it, vi } from "vitest";
import { fetchYahooFx, fetchYahooHistory, fetchYahooQuote, normalizeYahooCurrency, toYahooSymbol } from "./yahoo";

describe("yahoo provider helpers", () => {
  it("maps MICs to Yahoo ticker symbols", () => {
    expect(toYahooSymbol("AZN", "XLON")).toBe("AZN.L");
    expect(toYahooSymbol("KOZ1", "XFRA")).toBe("KOZ1.F");
    expect(toYahooSymbol("BRK.B", "XNYS")).toBe("BRK-B");
    expect(toYahooSymbol("CORD", "BATS")).toBe("CORD");
  });

  it("normalizes GBp to GBX", () => {
    expect(normalizeYahooCurrency("GBp", "GBP")).toBe("GBX");
    expect(normalizeYahooCurrency("EUR", "EUR")).toBe("EUR");
  });

  it("parses quote, FX, and daily history", async () => {
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("AZN.L")) {
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    symbol: "AZN.L",
                    currency: "GBp",
                    regularMarketPrice: 13652,
                    regularMarketTime: 1734620000,
                    chartPreviousClose: 14000,
                  },
                  timestamp: [1734537600, 1734624000],
                  indicators: {
                    quote: [
                      {
                        open: [13700, 13600],
                        high: [13800, 13700],
                        low: [13550, 13500],
                        close: [13680, 13652],
                        volume: [1000, 1200],
                      },
                    ],
                  },
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (s.includes("USDGBP%3DX") || s.includes("USDGBP=X")) {
        return new Response(
          JSON.stringify({
            chart: { result: [{ meta: { regularMarketPrice: 0.783, regularMarketTime: 1734620000 } }] },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const q = await fetchYahooQuote("AZN", "XLON", "GBX", mockFetch as unknown as typeof fetch);
    expect(q).toMatchObject({ price: "13652", previousClose: "13680", currency: "GBX" });

    const fx = await fetchYahooFx("USD", "GBP", mockFetch as unknown as typeof fetch);
    expect(fx).toMatchObject({ rate: "0.783" });

    const hist = await fetchYahooHistory("AZN.L", "GBX", mockFetch as unknown as typeof fetch);
    expect(hist?.currency).toBe("GBX");
    expect(hist?.bars).toHaveLength(2);
    expect(hist?.bars[1]?.close).toBe(13652);
  });
});
