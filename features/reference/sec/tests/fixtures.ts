import { vi } from "vitest";
import type { Bar, Listing } from "@shared/api";
import { resetHistoryCache, resetPriceStore } from "@shared/market";

export const TODAY = "2026-12-10";

export const nvda: Listing = {
  listingId: "XNAS:NVDA", symbol: "NVDA", exchange: "XNAS", name: "NVIDIA Corp", assetClass: "equity",
  currency: "USD", securityId: "s1", active: true, source: "securities",
};
export const aapl: Listing = { ...nvda, listingId: "XNAS:AAPL", symbol: "AAPL", name: "Apple Inc", securityId: null, source: "directory" };
export const vod: Listing = {
  listingId: "XLON:VOD", symbol: "VOD", exchange: "XLON", name: "Vodafone Group", assetClass: "equity",
  currency: "GBX", securityId: "s9", active: true, source: "securities",
};
export const spy: Listing = { ...nvda, listingId: "ARCX:SPY", symbol: "SPY", exchange: "ARCX", name: "SPDR S&P 500", assetClass: "etf", securityId: null, source: "directory" };

const dayMs = 86_400_000;

/** `n` weekday bars ending on `end` (YYYY-MM-DD, a weekday), oldest first, close = start + index, high = low = close. */
export function mkBars(n: number, end = "2026-12-09", start = 100, flat?: number): Bar[] {
  const dates: string[] = [];
  let t = Date.parse(`${end}T00:00:00Z`);
  while (dates.length < n) {
    const dow = new Date(t).getUTCDay();
    if (dow !== 0 && dow !== 6) dates.unshift(new Date(t).toISOString().slice(0, 10));
    t -= dayMs;
  }
  return dates.map((date, i) => {
    const close = flat ?? start + i;
    return { date, open: close, high: close, low: close, close, volume: 1000 + i };
  });
}

export const history = (listing: Listing, bars: Bar[], over: Record<string, unknown> = {}) => ({
  listingId: listing.listingId, currency: listing.currency, bars, source: "twelvedata", fetchedAt: "2026-12-09T22:00:00Z",
  stale: false, reason: null, retryAfterSeconds: null, ...over,
});

export const quote = (price: string, over: Record<string, unknown> = {}) => ({
  price, previousClose: null, currency: "USD", asOf: "2026-12-09T21:00:00Z", source: "twelvedata", marketOpen: false, stale: false, ...over,
});

export const quotes = (map: Record<string, unknown>, fx: Record<string, unknown> = {}) => ({
  base: "GBP", quotes: map, missing: {}, fx, budget: { usedToday: 0, dailyLimit: 800, noKey: false },
});

export const detail = {
  open: "495", high: "510", low: "490", volume: "1500000", averageVolume: "2000000", week52Low: "300", week52High: "700",
};

export const POSITION = {
  securityId: "s1", symbol: "NVDA", exchange: "XNAS", name: "NVIDIA Corp", assetClass: "equity", currency: "USD",
  quantity: "100", avgCost: "400", realisedPnl: "0", updatedAt: "2026-12-09T10:00:00Z",
};

export const trade = (o: Record<string, unknown>) => ({
  tradeId: "t1", securityId: "s1", symbol: "NVDA", exchange: "XNAS", name: "NVIDIA Corp", currency: "USD", side: "buy",
  quantity: "100", price: "400", fees: "1", tradeDate: "2026-06-01", settleDate: null, status: "booked", supersedes: null,
  note: null, createdBy: "AB", createdAt: "2026-06-01T10:00:00Z", version: 1, ...o,
});

export const fxHistory = (rate: number) => history({ ...nvda, listingId: "FX:GBPUSD", currency: "USD" }, mkBars(700, "2026-12-09", 0, rate));

export function resetMarket(): void {
  resetPriceStore();
  resetHistoryCache();
}

export function fakeToday(): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
}
