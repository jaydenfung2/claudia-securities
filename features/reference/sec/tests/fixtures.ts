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

const M = 1_000_000;

const period = (label: string, fiscalYear: number, fiscalQuarter: number | null, end: string, values: Record<string, number | null>, derived?: string[]) => ({
  label, fiscalYear, fiscalQuarter, start: null, end, form: fiscalQuarter ? "10-Q" : "10-K", filed: end, values, ...(derived ? { derived } : {}),
});

const qv = (revenue: number, extra: Record<string, number | null> = {}) => ({
  revenue: revenue * M, grossProfit: revenue * 0.5 * M, operatingIncome: revenue * 0.25 * M, netIncome: revenue * 0.2 * M, epsDiluted: 0.5,
  dilutedShares: 100 * M, cash: 50 * M, totalAssets: 500 * M, totalLiabilities: 300 * M, equity: 200 * M, longTermDebt: 30 * M,
  operatingCashFlow: 10 * M, capex: 2 * M, dividendsPerShare: 0.2, ...extra,
});

/** FY2024 revenue 100m, FY2025 revenue 120m. Last four quarters 25, 28, 30, 37 (sum 120m), Q4 derived. */
export const fundamentals = (over: Record<string, unknown> = {}) => ({
  listingId: "XNAS:NVDA", cik: "0001045810", entityName: "NVIDIA Corp", currency: "USD", taxonomy: "us-gaap",
  tags: { revenue: "Revenues", netIncome: "NetIncomeLoss" },
  annual: [
    period("FY2023", 2023, null, "2023-01-29", qv(80, { epsDiluted: 1.0, equity: 100 * M })),
    period("FY2024", 2024, null, "2024-01-28", qv(100, { epsDiluted: 1.5, equity: 150 * M })),
    period("FY2025", 2025, null, "2025-01-26", qv(120, { epsDiluted: 2.0 })),
  ],
  quarterly: [
    period("Q1 FY2024", 2024, 1, "2024-04-28", qv(20)),
    period("Q2 FY2024", 2024, 2, "2024-07-28", qv(22)),
    period("Q3 FY2024", 2024, 3, "2024-10-27", qv(24)),
    period("Q4 FY2024", 2024, 4, "2025-01-26", qv(25), ["revenue", "netIncome"]),
    period("Q1 FY2025", 2025, 1, "2025-04-27", qv(28)),
    period("Q2 FY2025", 2025, 2, "2025-07-27", qv(30)),
    period("Q3 FY2025", 2025, 3, "2025-10-26", qv(37)),
  ],
  sharesOutstanding: { value: 100 * M, asOf: "2026-11-15" },
  latestFiling: { form: "10-Q", filed: "2026-11-20", accession: "0001-26-000001" },
  builtAt: "2026-12-09T22:00:00Z", stale: false, reason: null, ...over,
});

export const emptyFundamentals = (reason: string | null, over: Record<string, unknown> = {}) =>
  fundamentals({ cik: null, entityName: null, currency: null, annual: [], quarterly: [], sharesOutstanding: null, latestFiling: null, builtAt: null, reason, ...over });

export const filingsResponse = (over: Record<string, unknown> = {}) => ({
  listingId: "XNAS:NVDA", cik: "0001045810", entityName: "NVIDIA Corp", industry: "Semiconductors & Related Devices", sic: "3674", fiscalYearEnd: "0126",
  filings: [
    { form: "10-Q", filed: "2026-11-20", reportDate: "2026-10-26", accession: "a1", description: "10-Q", url: "https://www.sec.gov/Archives/a1.htm" },
    { form: "8-K", filed: "2026-11-19", reportDate: null, accession: "a2", description: "Results", url: "https://www.sec.gov/Archives/a2.htm" },
    { form: "4", filed: "2026-11-10", reportDate: "2026-11-08", accession: "a3", description: "Statement of changes", url: "https://www.sec.gov/Archives/a3.htm" },
    { form: "4/A", filed: "2026-11-11", reportDate: "2026-11-08", accession: "a4", description: "Amended", url: "https://www.sec.gov/Archives/a4.htm" },
    { form: "10-K", filed: "2026-02-26", reportDate: "2026-01-25", accession: "a5", description: "10-K", url: "https://www.sec.gov/Archives/a5.htm" },
  ],
  stale: false, reason: null, ...over,
});
