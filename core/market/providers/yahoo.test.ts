import { describe, expect, it, vi } from "vitest";
import {
  fetchYahooFx,
  fetchYahooHistory,
  fetchYahooQuote,
  normalizeYahooCurrency,
  scaleYahooCurrency,
  toYahooSymbol,
} from "./yahoo";

describe("yahoo provider helpers", () => {
  it("maps MICs to Yahoo ticker symbols", () => {
    expect(toYahooSymbol("AZN", "XLON")).toBe("AZN.L");
    expect(toYahooSymbol("AZN.L", "XLON")).toBe("AZN.L");
    expect(toYahooSymbol("RR.", "XLON")).toBe("RR.L");
    expect(toYahooSymbol("BP.", "XLON")).toBe("BP.L");
    expect(toYahooSymbol("BT.A", "XLON")).toBe("BT-A.L");
    expect(toYahooSymbol("KOZ1", "XFRA")).toBe("KOZ1.F");
    expect(toYahooSymbol("BRK.B", "XNYS")).toBe("BRK-B");
    expect(toYahooSymbol("CORD", "BATS")).toBe("CORD");
  });

  it("normalizes GBp to GBX and scales between GBX and GBP", () => {
    expect(normalizeYahooCurrency("GBp", "GBP")).toBe("GBX");
    expect(normalizeYahooCurrency("EUR", "EUR")).toBe("EUR");
    expect(scaleYahooCurrency("GBp", "GBX")).toEqual({ factor: 1, currency: "GBX" });
    expect(scaleYahooCurrency("GBp", "GBP")).toEqual({ factor: 0.01, currency: "GBP" });
    expect(scaleYahooCurrency("GBP", "GBX")).toEqual({ factor: 100, currency: "GBX" });
    expect(scaleYahooCurrency("GBP", "GBP")).toEqual({ factor: 1, currency: "GBP" });
    expect(scaleYahooCurrency("USD", "USD")).toEqual({ factor: 1, currency: "USD" });
  });

  it("parses quote, FX, and daily history with GBX/GBP scaling", async () => {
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
                    regularMarketDayHigh: 13750,
                    regularMarketDayLow: 13500,
                    fiftyTwoWeekHigh: 14500,
                    fiftyTwoWeekLow: 11000,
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
      if (s.includes("VUKE.L")) {
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    symbol: "VUKE.L",
                    currency: "GBP",
                    regularMarketPrice: 38.5,
                    regularMarketTime: 1734620000,
                    previousClose: 38.0,
                  },
                  timestamp: [1734537600, 1734624000],
                  indicators: {
                    quote: [
                      {
                        open: [38.0, 38.2],
                        high: [38.3, 38.6],
                        low: [37.9, 38.1],
                        close: [38.0, 38.5],
                        volume: [5000, 6000],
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

    // GBp quote converted when security expects GBP
    const qGbp = await fetchYahooQuote("AZN", "XLON", "GBP", mockFetch as unknown as typeof fetch);
    expect(qGbp).toMatchObject({ price: "136.52", previousClose: "136.8", currency: "GBP" });
    expect(qGbp?.detail?.high).toBe("137.5");

    // GBP quote converted when security expects GBX
    const qGbx = await fetchYahooQuote("VUKE", "XLON", "GBX", mockFetch as unknown as typeof fetch);
    expect(qGbx).toMatchObject({ price: "3850", previousClose: "3800", currency: "GBX" });

    const fx = await fetchYahooFx("USD", "GBP", mockFetch as unknown as typeof fetch);
    expect(fx).toMatchObject({ rate: "0.783" });

    const hist = await fetchYahooHistory("AZN.L", "GBX", mockFetch as unknown as typeof fetch);
    expect(hist?.currency).toBe("GBX");
    expect(hist?.bars).toHaveLength(2);
    expect(hist?.bars[1]?.close).toBe(13652);

    const histScaledDown = await fetchYahooHistory("AZN.L", "GBP", mockFetch as unknown as typeof fetch);
    expect(histScaledDown?.currency).toBe("GBP");
    expect(histScaledDown?.bars[1]?.close).toBeCloseTo(136.52, 4);

    const histScaledUp = await fetchYahooHistory("VUKE.L", "GBX", mockFetch as unknown as typeof fetch);
    expect(histScaledUp?.currency).toBe("GBX");
    expect(histScaledUp?.bars[1]?.close).toBeCloseTo(3850, 4);
  });
});
