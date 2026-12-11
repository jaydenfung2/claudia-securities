/** Helpers for the local data layer's tests: a fake Platform and fixture data. */
import { vi } from "vitest";
import type { ExternalSource, Platform, RawResponse } from "../platform";
import type { SyncResponse } from "../api/sync";

export interface FakeCall {
  method: string;
  path: string;
  body?: string;
  headers?: Record<string, string>;
}

export interface FakePlatform extends Platform {
  serverCalls: FakeCall[];
  externalCalls: { source: ExternalSource; path: string }[];
  /** Answer for server calls. Default: 404. */
  onServer: (call: FakeCall) => RawResponse | Promise<RawResponse>;
  onExternal: (source: ExternalSource, path: string) => RawResponse | Promise<RawResponse>;
  contactEmail: string | null;
}

export const json = (body: unknown, status = 200): RawResponse => ({ status, body: JSON.stringify(body), contentType: "application/json" });

export function makeFakePlatform(): FakePlatform {
  const p: FakePlatform = {
    kind: "web",
    serverCalls: [],
    externalCalls: [],
    contactEmail: null,
    onServer: () => json({ error: { code: "not_found", message: "no" } }, 404),
    onExternal: () => ({ status: 404, body: "", contentType: null }),
    server: vi.fn(async (method: string, path: string, body?: string, headers?: Record<string, string>) => {
      const call: FakeCall = { method, path, ...(body !== undefined ? { body } : {}), ...(headers ? { headers } : {}) };
      p.serverCalls.push(call);
      return p.onServer(call);
    }),
    external: vi.fn(async (source: ExternalSource, path: string) => {
      p.externalCalls.push({ source, path });
      return p.onExternal(source, path);
    }),
    externalStatus: async () => ({ twelvedata: false }),
    setContactEmail: vi.fn(async (email: string) => {
      p.contactEmail = email;
    }),
  };
  return p;
}

export const ME = { userId: "u1", email: "ab@example.com", username: "ab", initials: "AB", role: "admin" as const };

export function syncResponse(over: Partial<SyncResponse> = {}): SyncResponse {
  return {
    cursor: 10,
    full: true,
    portfolios: [],
    securities: [],
    trades: [],
    positions: [],
    users: [],
    pricesDaily: [],
    serverTime: "2026-12-11T00:00:00.000Z",
    ...over,
  };
}

export const sec = (securityId: string, symbol: string, name: string, over: Record<string, unknown> = {}) => ({
  securityId,
  symbol,
  exchange: "XNAS",
  name,
  assetClass: "equity",
  currency: "USD",
  isin: null,
  active: true,
  version: 1,
  ...over,
});

export const trade = (tradeId: string, over: Record<string, unknown> = {}) => ({
  tradeId,
  portfolioId: "pf1",
  securityId: "s1",
  symbol: "MSFT",
  exchange: "XNAS",
  name: "Microsoft",
  currency: "USD",
  side: "buy" as const,
  quantity: "10",
  price: "100",
  fees: "0",
  tradeDate: "2026-12-01",
  settleDate: "2026-12-03",
  status: "booked" as const,
  supersedes: null,
  note: null,
  createdBy: "AB",
  createdAt: "2026-12-01T10:00:00.000Z",
  version: 1,
  ...over,
});

export const NASDAQ_FILE = [
  "Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares",
  "AAPL|Apple Inc. - Common Stock|Q|N|N|100|N|N",
  "QQQ|Invesco QQQ Trust, Series 1|G|N|N|100|Y|N",
  "ZZZZ|Test Co|Q|Y|N|100|N|N",
  "BAD SYM|Bad|Q|N|N|100|N|N",
  "File Creation Time: 1211202604:00|||||||",
  "",
].join("\r\n");

export const OTHER_FILE = [
  "ACT Symbol|Security Name|Exchange|CQS Symbol|ETF|Round Lot Size|Test Issue|NASDAQ Symbol",
  "BRK.B|Berkshire Hathaway Inc. Class B|N|BRK.B|N|100|N|BRK.B",
  "SPY|SPDR S&P 500 ETF Trust|P|SPY|Y|100|N|SPY",
  "XYZ|Odd Exchange|Q|XYZ|N|100|N|XYZ",
  "AAPL|Duplicate on NYSE?|N|AAPL|N|100|N|AAPL",
  "File Creation Time: 1211202604:00|||||||",
].join("\n");

export const SEC_FILE = JSON.stringify({
  fields: ["cik", "name", "ticker", "exchange"],
  data: [
    [320193, "Apple Inc.", "AAPL", "Nasdaq"],
    [1067983, "Berkshire Hathaway", "BRK-B", "NYSE"],
  ],
});
