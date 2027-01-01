import { afterEach, describe, expect, it, vi } from "vitest";
import { clearCboeQuoteCache, fetchCboeQuote, parseCboeQuote } from "./fallbackQuote";
import * as platform from "@shared/platform";

afterEach(() => {
  clearCboeQuoteCache();
  vi.restoreAllMocks();
});

describe("Cboe fallback quote", () => {
  it("parses underlying price, change %, volume, and 52W range", () => {
    const q = parseCboeQuote("NVDA", {
      data: {
        current_price: 141.88,
        prev_day_close: 140.0,
        volume: 55000000,
        high: 143.0,
        low: 139.5,
        high_52w: 153.13,
        low_52w: 86.62,
        timestamp: "2026-12-19T21:00:00Z",
      },
    });
    expect(q).not.toBeNull();
    expect(q!.price).toBeCloseTo(141.88, 2);
    expect(q!.changePct).toBeCloseTo(((141.88 - 140) / 140) * 100, 4);
    expect(q!.week52High).toBeCloseTo(153.13, 2);
    expect(q!.source).toBe("cboe");
  });

  it("skips non-US symbols and caches results", async () => {
    const ext = vi.fn().mockResolvedValue({
      status: 200,
      body: JSON.stringify({ data: { current_price: 100.5 } }),
      contentType: "application/json",
    });
    vi.spyOn(platform, "getPlatform").mockReturnValue({
      kind: "web",
      server: vi.fn(),
      external: ext,
      externalStatus: vi.fn(),
      setContactEmail: vi.fn(),
      openExternal: vi.fn(),
    });
    expect(await fetchCboeQuote("AZN.L")).toBeNull();
    expect(await fetchCboeQuote("KOZ1")).toBeNull();
    expect(await fetchCboeQuote("XFRA:KOZ1")).toBeNull();
    expect(ext).not.toHaveBeenCalled();

    const first = await fetchCboeQuote("AAPL");
    const second = await fetchCboeQuote("AAPL");
    expect(first?.price).toBe(100.5);
    expect(second?.price).toBe(100.5);
    expect(ext).toHaveBeenCalledTimes(1);
  });
});
