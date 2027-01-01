import { describe, expect, it } from "vitest";
import type { Bar, Trade } from "@shared/api";
import type { DailyClosePoint, RiskPositionInput } from "@features/analytics/risk/types";
import {
  carinoLink,
  computeFactorAttribution,
  resolvePeriodRange,
  type FactorAttrPeriod,
} from "../factorAttrMath";

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNormal(rand: () => number): () => number {
  return () => {
    const u1 = Math.max(1e-12, rand());
    const u2 = rand();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
}

function makeDates(count: number): string[] {
  const out: string[] = [];
  const start = Date.UTC(2024, 0, 2);
  let cur = start;
  while (out.length < count) {
    const d = new Date(cur);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.toISOString().slice(0, 10));
    cur += 86_400_000;
  }
  return out;
}

function returnsToCloses(dates: string[], returns: number[], start = 100): DailyClosePoint[] {
  const pts: DailyClosePoint[] = [{ date: dates[0]!, close: start }];
  let px = start;
  for (let i = 0; i < returns.length; i++) {
    px *= 1 + returns[i]!;
    pts.push({ date: dates[i + 1]!, close: px });
  }
  return pts;
}

describe("factorAttrMath", () => {
  describe("resolvePeriodRange", () => {
    it("resolves all period presets and custom ranges cleanly", () => {
      expect(resolvePeriodRange("1W", "2025-05-15")).toEqual({
        fromDate: "2025-05-08",
        toDate: "2025-05-15",
      });
      expect(resolvePeriodRange("1M", "2025-05-15")).toEqual({
        fromDate: "2025-04-15",
        toDate: "2025-05-15",
      });
      expect(resolvePeriodRange("3M", "2025-05-15")).toEqual({
        fromDate: "2025-02-13",
        toDate: "2025-05-15",
      });
      expect(resolvePeriodRange("YTD", "2025-05-15")).toEqual({
        fromDate: "2025-01-01",
        toDate: "2025-05-15",
      });
      expect(resolvePeriodRange("1Y", "2025-05-15")).toEqual({
        fromDate: "2024-05-15",
        toDate: "2025-05-15",
      });
      // Reversed custom dates are normalized ascending
      expect(resolvePeriodRange("CUSTOM", "2025-05-15", "2025-04-01", "2025-02-01")).toEqual({
        fromDate: "2025-02-01",
        toDate: "2025-04-01",
      });
    });
  });

  describe("carinoLink", () => {
    it("guarantees exact geometric additivity across factors and alpha", () => {
      const total = [0.02, -0.015, 0.03, -0.005, 0.012];
      const f1 = [0.012, -0.01, 0.02, -0.004, 0.008];
      const f2 = [0.005, -0.002, 0.004, 0.001, 0.002];
      const res = carinoLink(total, [f1, f2]);
      expect(res.linked).toBe("carino");
      const sum = res.factorContribsPct.reduce((s, v) => s + v, 0) + res.alphaPct;
      expect(Math.abs(sum - res.totalReturnPct)).toBeLessThan(1e-10);
    });

    it("falls back to arithmetic linking if a daily return is <= -100%", () => {
      const res = carinoLink([-1, 0.05], [[ -0.8, 0.02 ]]);
      expect(res.linked).toBe("arithmetic");
      expect(Math.abs(res.factorContribsPct[0]! + res.alphaPct - res.totalReturnPct)).toBeLessThan(1e-10);
    });
  });

  describe("computeFactorAttribution", () => {
    function buildFixture() {
      const nReturns = 320;
      const dates = makeDates(nReturns + 1);
      const randN = makeNormal(makeRng(9001));

      const spyR = Array.from({ length: nReturns }, () => randN() * 0.01 + 0.0005);
      const smhR = spyR.map((r) => 1.3 * r + randN() * 0.009 + 0.0002);
      const xlfR = spyR.map((r) => 0.9 * r + randN() * 0.007);
      const xleR = spyR.map((r) => 0.7 * r + randN() * 0.01);
      const shyR = spyR.map((r) => -0.04 * r + randN() * 0.0015);
      const iefR = spyR.map((r, i) => -0.18 * r + 0.5 * shyR[i]! + randN() * 0.004);
      const tltR = spyR.map((r, i) => -0.3 * r + 0.6 * iefR[i]! + randN() * 0.007);
      const dxyR = spyR.map((r) => -0.2 * r + randN() * 0.005);
      const hygR = spyR.map((r) => 0.55 * r + randN() * 0.004);
      const lqdR = spyR.map((r) => 0.25 * r + randN() * 0.004);

      const nvdaR = spyR.map((r, i) => 1.15 * r + 0.7 * smhR[i]! + 0.0004 + randN() * 0.007);
      const jpmR = spyR.map((r, i) => 0.9 * r + 0.65 * xlfR[i]! - 0.2 * tltR[i]! + randN() * 0.005);
      const xomR = spyR.map((r, i) => 0.75 * r + 0.8 * xleR[i]! + randN() * 0.006);

      const positions: RiskPositionInput[] = [
        { symbol: "NVDA", name: "NVIDIA", sector: "Technology", industry: "Semiconductors", currency: "USD", quantity: 100, marketValueGbp: 50000 },
        { symbol: "JPM", name: "JPMorgan", sector: "Financials", currency: "USD", quantity: 100, marketValueGbp: 30000 },
        { symbol: "XOM", name: "Exxon", sector: "Energy", currency: "USD", quantity: 100, marketValueGbp: 20000 },
      ];

      return {
        dates,
        spyR,
        positions,
        positionSeries: {
          NVDA: returnsToCloses(dates, nvdaR),
          JPM: returnsToCloses(dates, jpmR),
          XOM: returnsToCloses(dates, xomR),
        },
        factorSeries: {
          SPY: returnsToCloses(dates, spyR),
          SMH: returnsToCloses(dates, smhR),
          XLF: returnsToCloses(dates, xlfR),
          XLE: returnsToCloses(dates, xleR),
          SHY: returnsToCloses(dates, shyR),
          IEF: returnsToCloses(dates, iefR),
          TLT: returnsToCloses(dates, tltR),
          "DX-Y.NYB": returnsToCloses(dates, dxyR),
          HYG: returnsToCloses(dates, hygR),
          LQD: returnsToCloses(dates, lqdR),
        },
      };
    }

    it("decomposes portfolio and every stock with exact additivity across all period presets", () => {
      const fx = buildFixture();
      const periods: FactorAttrPeriod[] = ["1W", "1M", "3M", "6M", "YTD", "1Y"];

      for (const period of periods) {
        const res = computeFactorAttribution({
          positions: fx.positions,
          positionSeries: fx.positionSeries,
          factorSeries: fx.factorSeries,
          navGbp: 100000,
          marketProxy: "SPY",
          enabledMacros: ["rates", "usd", "credit"],
          period,
        });

        expect(res.period).toBe(period);
        expect(res.periodObs).toBeGreaterThan(0);
        expect(res.maxOffDiagCorr).toBeLessThan(1e-10);

        // Portfolio summary exact additivity
        const topSum = res.marketContribPct + res.industryContribPct + res.macroContribPct + res.alphaPct;
        expect(Math.abs(topSum - res.totalReturnPct)).toBeLessThan(1e-8);

        // Row-by-row exact additivity
        const rowPctSum = res.factorRows.reduce((s, r) => s + r.contribPct, 0);
        const rowBpsSum = res.factorRows.reduce((s, r) => s + r.contribBps, 0);
        expect(Math.abs(rowPctSum - res.totalReturnPct)).toBeLessThan(1e-8);
        expect(Math.abs(rowBpsSum - res.totalReturnBps)).toBeLessThan(1e-5);

        // Detailed sector & macro splits present
        expect(res.industryRows.map((r) => r.shortLabel)).toEqual(["SMH", "XLF", "XLE"]);
        expect(res.macroRows.map((r) => r.sourceLabel)).toEqual(["SHY", "IEF", "TLT", "DX-Y.NYB", "HYG−LQD"]);

        // Cumulative curve final point reconciles to totalReturnPct
        const lastPt = res.cumulativeSeries[res.cumulativeSeries.length - 1]!;
        expect(Math.abs(lastPt.totalPct - res.totalReturnPct)).toBeLessThan(1e-8);
        expect(
          Math.abs(lastPt.marketPct + lastPt.industryPct + lastPt.macroPct + lastPt.alphaPct - lastPt.totalPct),
        ).toBeLessThan(1e-8);

        // Individual stock exact additivity
        expect(res.stocks).toHaveLength(3);
        for (const s of res.stocks) {
          const sSum = s.marketContribPct + s.industryContribPct + s.macroContribPct + s.alphaPct;
          expect(Math.abs(sSum - s.periodReturnPct)).toBeLessThan(1e-8);
          expect(Math.abs(s.factorImpactBps + s.alphaImpactBps - s.totalImpactBps)).toBeLessThan(1e-5);
          expect(Number.isFinite(s.periodReturnPct)).toBe(true);
        }
      }
    });

    it("attributes 100% of return to Market for a pure SPY portfolio (zero alpha/industry/macro)", () => {
      const nReturns = 120;
      const dates = makeDates(nReturns + 1);
      const randN = makeNormal(makeRng(55));
      const spyR = Array.from({ length: nReturns }, () => randN() * 0.01 + 0.001);
      const tltR = Array.from({ length: nReturns }, () => randN() * 0.006);
      const spyCloses = returnsToCloses(dates, spyR);

      const res = computeFactorAttribution({
        positions: [
          { symbol: "SPY", name: "SPDR S&P 500", sector: "Broad", currency: "USD", quantity: 100, marketValueGbp: 100000 },
        ],
        positionSeries: { SPY: spyCloses },
        factorSeries: {
          SPY: spyCloses,
          IWM: returnsToCloses(dates, spyR.map((r) => 1.1 * r + randN() * 0.007)),
          SHY: returnsToCloses(dates, tltR.map((r) => 0.2 * r + randN() * 0.001)),
          IEF: returnsToCloses(dates, tltR.map((r) => 0.5 * r + randN() * 0.003)),
          TLT: returnsToCloses(dates, tltR),
        },
        navGbp: 100000,
        marketProxy: "SPY",
        enabledMacros: ["rates"],
        period: "3M",
      });

      expect(res.totalReturnPct).toBeGreaterThan(0);
      expect(Math.abs(res.marketContribPct - res.totalReturnPct)).toBeLessThan(1e-8);
      expect(Math.abs(res.industryContribPct)).toBeLessThan(1e-8);
      expect(Math.abs(res.macroContribPct)).toBeLessThan(1e-8);
      expect(Math.abs(res.alphaPct)).toBeLessThan(1e-8);
    });

    it("supports tradeReplay day-by-day attribution (mid-window entry, closed position, SI/CUSTOM, factor curves)", () => {
      const nReturns = 120;
      const dates = makeDates(nReturns + 1);
      const randN = makeNormal(makeRng(777));

      const spyR = Array.from({ length: nReturns }, () => randN() * 0.01 + 0.0006);
      const xlvR = spyR.map((r) => 0.85 * r + randN() * 0.007);
      const xlkR = spyR.map((r) => 1.2 * r + randN() * 0.008);
      const shyR = spyR.map((r) => -0.04 * r + randN() * 0.0015);
      const iefR = spyR.map((r, i) => -0.15 * r + 0.4 * shyR[i]! + randN() * 0.003);
      const tltR = spyR.map((r, i) => -0.25 * r + 0.5 * iefR[i]! + randN() * 0.006);
      const dxyR = spyR.map((r) => -0.2 * r + randN() * 0.004);
      const hygR = spyR.map((r) => 0.5 * r + randN() * 0.003);
      const lqdR = spyR.map((r) => 0.25 * r + randN() * 0.003);

      const llyR = spyR.map((r, i) => 0.7 * r + 0.65 * xlvR[i]! + 0.0008 + randN() * 0.006);
      const msftR = spyR.map((r, i) => 1.1 * r + 0.5 * xlkR[i]! + 0.0003 + randN() * 0.005);

      const toBars = (pts: DailyClosePoint[]): Bar[] =>
        pts.map((p) => ({ date: p.date, open: p.close, high: p.close, low: p.close, close: p.close, volume: null }));

      const llyPts = returnsToCloses(dates, llyR, 800);
      const msftPts = returnsToCloses(dates, msftR, 400);
      const llyEntryIdx = 100; // bought late in window
      const msftOpenIdx = 40;
      const msftCloseIdx = 90; // closed before window end

      const mkTrade = (over: Partial<Trade> & Pick<Trade, "tradeId" | "securityId" | "symbol" | "side" | "quantity" | "price" | "tradeDate">): Trade => ({
        exchange: "XNYS",
        name: over.symbol,
        currency: "USD",
        fees: "0",
        settleDate: over.tradeDate,
        status: "booked",
        supersedes: null,
        note: null,
        fxRate: "0.8",
        settlementCurrency: "GBP",
        sizingMode: "shares",
        execPriceSource: "test",
        linkedTradeId: null,
        createdBy: "JF",
        createdAt: `${over.tradeDate}T12:00:00Z`,
        version: 1,
        ...over,
      });

      const trades: Trade[] = [
        mkTrade({
          tradeId: "t_msft_buy",
          securityId: "s_msft",
          symbol: "MSFT",
          side: "buy",
          quantity: "20",
          price: String(msftPts[msftOpenIdx]!.close),
          tradeDate: dates[msftOpenIdx]!,
        }),
        mkTrade({
          tradeId: "t_msft_sell",
          securityId: "s_msft",
          symbol: "MSFT",
          side: "sell",
          quantity: "20",
          price: String(msftPts[msftCloseIdx]!.close),
          tradeDate: dates[msftCloseIdx]!,
        }),
        mkTrade({
          tradeId: "t_lly_buy",
          securityId: "s_lly",
          symbol: "LLY",
          side: "buy",
          quantity: "10",
          price: String(llyPts[llyEntryIdx]!.close),
          tradeDate: dates[llyEntryIdx]!,
        }),
      ];

      const res = computeFactorAttribution({
        positions: [],
        positionSeries: {},
        factorSeries: {
          SPY: returnsToCloses(dates, spyR),
          XLV: returnsToCloses(dates, xlvR),
          XLK: returnsToCloses(dates, xlkR),
          SHY: returnsToCloses(dates, shyR),
          IEF: returnsToCloses(dates, iefR),
          TLT: returnsToCloses(dates, tltR),
          "DX-Y.NYB": returnsToCloses(dates, dxyR),
          HYG: returnsToCloses(dates, hygR),
          LQD: returnsToCloses(dates, lqdR),
        },
        navGbp: 20_000,
        marketProxy: "SPY",
        enabledMacros: ["rates", "usd", "credit"],
        period: "SI",
        tradeReplay: {
          trades,
          posBarsBySecId: {
            s_lly: toBars(llyPts),
            s_msft: toBars(msftPts),
          },
          fxBarsByCcy: {
            USD: { pair: "GBPUSD", bars: dates.map((d) => ({ date: d, open: 1.25, high: 1.25, low: 1.25, close: 1.25, volume: null })) },
          },
          sectorBySymbol: { LLY: "Healthcare", MSFT: "Technology" },
          startingCapital: 20_000,
          baseCurrency: "GBP",
          inceptionDateIso: dates[msftOpenIdx]!,
          refDateIso: dates[dates.length - 1]!,
        },
      });

      expect(res.maxOffDiagCorr).toBeLessThan(1e-10);
      expect(res.periodObs).toBeGreaterThan(0);

      // Exact Carino additivity across factorRows (including fx if present)
      const rowPctSum = res.factorRows.reduce((s, r) => s + r.contribPct, 0);
      expect(Math.abs(rowPctSum - res.totalReturnPct)).toBeLessThan(1e-8);

      // Mid-window entry LLY: heldDays matches post-entry days only, entryDate & entryPrice exact
      const llyRow = res.stocks.find((s) => s.symbol === "LLY")!;
      expect(llyRow).toBeDefined();
      expect(llyRow.closed).toBe(false);
      expect(llyRow.entryDate).toBe(dates[llyEntryIdx]);
      expect(llyRow.entryPrice).toBeCloseTo(llyPts[llyEntryIdx]!.close, 6);
      expect(llyRow.heldDays).toBe(dates.length - llyEntryIdx);

      // Closed holding MSFT appears with closed: true and only counts held days
      const msftRow = res.stocks.find((s) => s.symbol === "MSFT")!;
      expect(msftRow).toBeDefined();
      expect(msftRow.closed).toBe(true);
      expect(msftRow.heldDays).toBe(msftCloseIdx - msftOpenIdx + 1);

      // Sum of stock totalImpactBps equals portfolio totalReturnBps
      const stockBpsSum = res.stocks.reduce((s, r) => s + r.totalImpactBps, 0);
      expect(Math.abs(stockBpsSum - res.totalReturnBps)).toBeLessThan(1e-5);

      // Every factor row has a cumulative curve whose last point matches contribPct and factorReturnPct
      for (const row of res.factorRows) {
        const pts = res.factorCumulativeByKey[row.key];
        expect(pts).toBeDefined();
        expect(pts!.length).toBe(res.periodObs);
        const last = pts![pts!.length - 1]!;
        expect(Math.abs(last.contribPct - row.contribPct)).toBeLessThan(1e-8);
        if (row.factorReturnPct !== null) {
          expect(last.factorRetPct).not.toBeNull();
          expect(Math.abs(last.factorRetPct! - row.factorReturnPct)).toBeLessThan(1e-8);
        }
      }

      // Historical CUSTOM range must ignore live quotes beyond customTo
      const customEnd = dates[85]!;
      const customRes = computeFactorAttribution({
        positions: [],
        positionSeries: {},
        factorSeries: {
          SPY: returnsToCloses(dates, spyR),
          XLV: returnsToCloses(dates, xlvR),
          XLK: returnsToCloses(dates, xlkR),
          TLT: returnsToCloses(dates, tltR),
        },
        navGbp: 20_000,
        marketProxy: "SPY",
        enabledMacros: ["rates"],
        period: "CUSTOM",
        customFrom: dates[msftOpenIdx]!,
        customTo: customEnd,
        tradeReplay: {
          trades,
          posBarsBySecId: { s_lly: toBars(llyPts), s_msft: toBars(msftPts) },
          fxBarsByCcy: {
            USD: { pair: "GBPUSD", bars: dates.map((d) => ({ date: d, open: 1.25, high: 1.25, low: 1.25, close: 1.25, volume: null })) },
          },
          quotes: {
            s_msft: { price: "999999", previousClose: null, currency: "USD", asOf: `${dates[dates.length - 1]}T00:00:00Z`, source: "yahoo", marketOpen: null, stale: false },
          },
          sectorBySymbol: { LLY: "Healthcare", MSFT: "Technology" },
          startingCapital: 20_000,
          baseCurrency: "GBP",
          inceptionDateIso: dates[msftOpenIdx]!,
          refDateIso: dates[dates.length - 1]!,
        },
      });
      // LLY wasn't bought yet on dates[85], so it must NOT appear in the custom window!
      expect(customRes.stocks.find((s) => s.symbol === "LLY")).toBeUndefined();
      // MSFT was still open on dates[85] and live quote 999999 must NOT leak into the historical custom end.
      const customMsft = customRes.stocks.find((s) => s.symbol === "MSFT")!;
      expect(customMsft).toBeDefined();
      expect(customMsft.closed).toBe(false);
      expect(Math.abs(customRes.totalReturnPct)).toBeLessThan(200);
    });
  });
});
