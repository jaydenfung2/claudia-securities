import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bar, Trade } from "@shared/api";
import { evaluatePortfolio, type HistoricalCurvePoint } from "@shared/portfolio/valuation";
import { mockFetch } from "@shared/testing/mockFetch";
import {
  buildNavHistoryCsv,
  buildPortfolioHoldingsCsv,
  buildTradesCsv,
  fetchAllPortfolioTrades,
} from "../portExport";

// eslint-disable-next-line no-control-regex
const ASCII_RE = /^[\x00-\x7F]*$/;

function parseCsvRows(csv: string): string[][] {
  return csv.split("\r\n").map((line) => {
    const out: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        out.push(cur);
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  });
}

const makeTrade = (over: Partial<Trade> = {}): Trade => ({
  tradeId: "t1",
  securityId: "s1",
  symbol: "MSFT",
  exchange: "XNAS",
  name: "Microsoft",
  currency: "USD",
  side: "buy",
  quantity: "10",
  price: "100",
  fees: "0",
  tradeDate: "2026-12-01",
  settleDate: "2026-12-03",
  status: "booked",
  supersedes: null,
  note: null,
  fxRate: "0.8",
  settlementCurrency: "GBP",
  sizingMode: "shares",
  execPriceSource: "yahoo",
  linkedTradeId: null,
  createdBy: "alice",
  proposedBy: "alice",
  approvedBy: "bobpm",
  approvedAt: "2026-12-01T14:10:00Z",
  rejectedBy: null,
  rejectedAt: null,
  rejectionReason: null,
  createdAt: "2026-12-01T14:05:12Z",
  version: 1,
  ...over,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("buildPortfolioHoldingsCsv", () => {
  it("exports equities plus GBP free cash, short proceeds, and foreign CASH positions in pure ASCII", () => {
    const trades: Trade[] = [
      makeTrade({ tradeId: "t1", securityId: "s_msft", symbol: "MSFT", side: "buy", quantity: "10", price: "100", fxRate: "0.8" }),
      makeTrade({ tradeId: "t2", securityId: "s_tsla", symbol: "TSLA", name: "Tesla", side: "short", quantity: "5", price: "50", fxRate: "0.8" }),
      makeTrade({
        tradeId: "t3",
        securityId: "sec_cash_usd",
        symbol: "USD",
        exchange: "CASH",
        name: "USD Cash",
        currency: "GBP",
        side: "buy",
        quantity: "500",
        price: "0.8",
        fxRate: "1",
      }),
    ];
    const valuation = evaluatePortfolio({
      startingCapital: 10_000,
      baseCurrency: "GBP",
      trades,
      quotes: {
        s_msft: { price: "110", previousClose: null, currency: "USD", asOf: "2026-12-10T10:00:00Z", source: "yahoo", marketOpen: true, stale: false },
        s_tsla: { price: "45", previousClose: null, currency: "USD", asOf: "2026-12-10T10:00:00Z", source: "yahoo", marketOpen: true, stale: false },
      },
      fx: {
        USD: { rate: "0.82", asOf: "2026-12-10T10:00:00Z", source: "yahoo", stale: false },
      },
    });

    const csv = buildPortfolioHoldingsCsv(valuation);
    expect(ASCII_RE.test(csv)).toBe(true);
    const [header, ...body] = parseCsvRows(csv);
    expect(header).toContain("FX to GBP");
    expect(header).toContain("Mkt Val (GBP)");
    expect(header?.join(",")).not.toMatch(/→|£/);

    const syms = body.map((r) => r[2]);
    expect(syms).toEqual(["MSFT", "TSLA", "GBP", "GBP_SHORT_PROCEEDS", "CASH:USD"]);

    const mvIdx = header!.indexOf("Mkt Val (GBP)");
    const wtIdx = header!.indexOf("Wt % NAV");
    const sharesIdx = header!.indexOf("Shares");
    const pxIdx = header!.indexOf("Live Px");
    const fxIdx = header!.indexOf("FX to GBP");

    for (const r of body) {
      const shares = Number(r[sharesIdx]);
      const px = Number(r[pxIdx]);
      const fx = Number(r[fxIdx]);
      const mv = Number(r[mvIdx]);
      expect(shares * px * fx).toBeCloseTo(mv, 1);
    }

    const mvSum = body.reduce((acc, r) => acc + Number(r[mvIdx]), 0);
    const wtSum = body.reduce((acc, r) => acc + Number(r[wtIdx]), 0);
    expect(mvSum).toBeCloseTo(valuation.totalNavGbp, 1);
    expect(wtSum).toBeCloseTo(100, 2);
  });

  it("handles a cash-only portfolio cleanly", () => {
    const valuation = evaluatePortfolio({ startingCapital: 25_000, baseCurrency: "GBP", trades: [] });
    const csv = buildPortfolioHoldingsCsv(valuation);
    expect(ASCII_RE.test(csv)).toBe(true);
    const [, ...body] = parseCsvRows(csv);
    expect(body).toHaveLength(1);
    expect(body[0]?.[0]).toBe("CASH");
    expect(body[0]?.[2]).toBe("GBP");
    expect(Number(body[0]?.[11])).toBeCloseTo(25_000, 2);
    expect(Number(body[0]?.[12])).toBeCloseTo(100, 4);
  });
});

describe("buildNavHistoryCsv", () => {
  it("outputs full chronological NAV history with returns and aligned benchmark in pure ASCII", () => {
    const curve: HistoricalCurvePoint[] = [
      { date: "2026-12-01", navGbp: 10000, freeCashGbp: 9000, shortProceedsGbp: 0, longGbp: 1000, shortGbp: 0, grossGbp: 1000, netGbp: 1000, twrIndex: 100 },
      { date: "2026-12-02", navGbp: 10500, freeCashGbp: 9000, shortProceedsGbp: 0, longGbp: 1500, shortGbp: 0, grossGbp: 1500, netGbp: 1500, twrIndex: 105 },
      { date: "2026-12-03", navGbp: 10290, freeCashGbp: 9000, shortProceedsGbp: 0, longGbp: 1290, shortGbp: 0, grossGbp: 1290, netGbp: 1290, twrIndex: 102.9 },
    ];
    const bench: Bar[] = [
      { date: "2026-12-01", open: 500, high: 500, low: 500, close: 500, volume: null },
      { date: "2026-12-02", open: 510, high: 510, low: 510, close: 510, volume: null },
    ];

    const csv = buildNavHistoryCsv(curve, bench, "SPY");
    expect(ASCII_RE.test(csv)).toBe(true);
    const [header, r1, r2, r3] = parseCsvRows(csv);
    expect(header).toEqual([
      "Date",
      "NAV (GBP)",
      "NAV Index",
      "Day Return %",
      "Cum Return %",
      "Free Cash (GBP)",
      "Short Proceeds (GBP)",
      "Long Exposure (GBP)",
      "Short Exposure (GBP)",
      "Gross Exposure (GBP)",
      "Net Exposure (GBP)",
      "Benchmark (SPY) Close",
      "Benchmark (SPY) Index",
    ]);
    expect(r1?.[3]).toBe("");
    expect(Number(r1?.[4])).toBeCloseTo(0, 4);
    expect(Number(r2?.[3])).toBeCloseTo(5, 4);
    expect(Number(r2?.[12])).toBeCloseTo(102, 4);
    expect(Number(r3?.[3])).toBeCloseTo(-2, 4);
    expect(Number(r3?.[4])).toBeCloseTo(2.9, 4);
    expect(Number(r3?.[11])).toBeCloseTo(510, 4);
  });

  it("leaves benchmark columns blank when no benchmark bars exist", () => {
    const curve: HistoricalCurvePoint[] = [
      { date: "2026-12-01", navGbp: 10000, freeCashGbp: 10000, shortProceedsGbp: 0, longGbp: 0, shortGbp: 0, grossGbp: 0, netGbp: 0, twrIndex: 100 },
    ];
    const [, r1] = parseCsvRows(buildNavHistoryCsv(curve, [], "SPY"));
    expect(r1?.[11]).toBe("");
    expect(r1?.[12]).toBe("");
  });
});

describe("buildTradesCsv", () => {
  it("computes GBP value for GBP, GBX, and USD trades, excludes cancelled by default, quotes notes, and strips non-ASCII", () => {
    const trades: Trade[] = [
      makeTrade({ tradeId: "t_usd", currency: "USD", quantity: "10", price: "100", fxRate: "0.8", note: 'Check, "now" → ok' }),
      makeTrade({ tradeId: "t_gbx", currency: "GBX", symbol: "VOD", exchange: "XLON", quantity: "100", price: "72", fxRate: null, status: "proposed", approvedBy: null }),
      makeTrade({ tradeId: "t_gbp", currency: "GBP", symbol: "CASH", exchange: "CASH", quantity: "50", price: "1", fxRate: null, status: "booked", approvedBy: "JF" }),
      makeTrade({ tradeId: "t_cancelled", currency: "GBP", symbol: "VOID", exchange: "XLON", quantity: "25", price: "10", fxRate: null, status: "cancelled", approvedBy: null }),
    ];

    const csv = buildTradesCsv(trades);
    expect(ASCII_RE.test(csv)).toBe(true);
    expect(csv).not.toContain("t_cancelled");
    expect(csv).not.toContain("VOID");
    const [header, rUsd, rGbx, rGbp] = parseCsvRows(csv);
    expect(header).toContain("FX to GBP");
    expect(header).toContain("GBP Value");
    expect(rUsd?.[10]).toBe("0.8");
    expect(rUsd?.[11]).toBe("800.00");
    expect(rUsd?.[18]).toBe('Check, "now" -> ok');
    expect(rGbx?.[10]).toBe("0.01");
    expect(rGbx?.[11]).toBe("72.00");
    expect(rGbx?.[16]).toBe("Pending");
    expect(rGbp?.[10]).toBe("1");
    expect(rGbp?.[11]).toBe("50.00");
    expect(rGbp?.[16]).toBe("JF");

    const withCancelled = buildTradesCsv(trades, { includeCancelled: true });
    expect(withCancelled).toContain("t_cancelled");
    expect(withCancelled).toContain("VOID");
  });
});

describe("fetchAllPortfolioTrades", () => {
  it("returns initial trades immediately when fewer than 200 rows", async () => {
    const { calls } = mockFetch([]);
    const initial = [makeTrade({ tradeId: "t1" }), makeTrade({ tradeId: "t2" })];
    const all = await fetchAllPortfolioTrades("p1", initial);
    expect(all.map((t) => t.tradeId)).toEqual(["t1", "t2"]);
    expect(calls).toHaveLength(0);
  });

  it("paginates via before= cursor until a short page and deduplicates tradeIds", async () => {
    const page1 = Array.from({ length: 200 }, (_, i) => makeTrade({ tradeId: `t_${i}` }));
    const page2 = [makeTrade({ tradeId: "t_199" }), makeTrade({ tradeId: "t_200" })];
    const { calls } = mockFetch([
      ["GET /api/portfolio/p1/trades?limit=200&before=t_199", page2],
    ]);

    const all = await fetchAllPortfolioTrades("p1", page1);
    expect(all).toHaveLength(201);
    expect(calls.map((c) => c.path)).toEqual(["/api/portfolio/p1/trades?limit=200&before=t_199"]);
  });
});
