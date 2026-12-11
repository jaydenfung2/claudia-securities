import { describe, expect, it } from "vitest";
import type { FundamentalsResponse } from "@shared/api";
import {
  currenciesMatch, fiscalYearEndText, fmtCap, fmtValue, freeCashFlow, growth, latestBalance, marketCapOf, ratiosFor, statementRows, ttmOf, valuationOf,
} from "../fa";
import { fundamentals } from "./fixtures";

const r = fundamentals() as unknown as FundamentalsResponse;

describe("fa maths", () => {
  it("formats values", () => {
    expect(fmtValue(1_234_500_000, "money")).toBe("1,234.5");
    expect(fmtValue(-2_500_000, "money")).toBe("−2.5");
    expect(fmtValue(2.345, "perShare")).toBe("2.35");
    expect(fmtValue(0.254, "pct")).toBe("25.4%");
    expect(fmtValue(null, "money")).toBe("n/a");
    expect(fmtCap(3.2e12)).toBe("3.20T");
    expect(fmtCap(4e9)).toBe("4.0B");
    expect(fmtCap(null)).toBe("n/a");
  });

  it("works out free cash flow", () => {
    expect(freeCashFlow({ operatingCashFlow: 10, capex: 3 })).toBe(7);
    expect(freeCashFlow({ operatingCashFlow: 10, capex: null })).toBeNull();
  });

  it("sums flows over four quarters and takes stock items from the latest", () => {
    const t = ttmOf(r.quarterly);
    expect(t?.revenue).toBe(120_000_000);
    expect(t?.epsDiluted).toBeCloseTo(2);
    expect(t?.cash).toBe(50_000_000);
    expect(ttmOf(r.quarterly.slice(-3))).toBeNull();
    const gap = r.quarterly.map((q, i) => (i === 6 ? { ...q, values: { ...q.values, revenue: null } } : q));
    expect(ttmOf(gap)?.revenue).toBeNull();
  });

  it("picks the newest balance sheet", () => {
    expect(latestBalance(r)?.equity).toBe(200_000_000);
    expect(latestBalance({ annual: [], quarterly: [] })).toBeNull();
  });

  it("works out the valuation at a price", () => {
    const v = valuationOf(r, 40);
    expect(v.marketCap).toBe(4_000_000_000);
    expect(v.pe).toBeCloseTo(20);
    expect(v.pb).toBeCloseTo(20);
    expect(v.evSales).toBeCloseTo(3980 / 120);
    expect(v.dividendYield).toBeCloseTo(0.8 / 40);
    expect(v.fcfYield).toBeCloseTo(32 / 4000);
  });

  it("falls back to the last full year without four quarters, and gives nulls without a price or with losses", () => {
    const noQ = { ...r, quarterly: [] } as FundamentalsResponse;
    expect(valuationOf(noQ, 40).pe).toBeCloseTo(20);
    expect(valuationOf(noQ, 40).pb).toBeCloseTo(20);
    expect(valuationOf(r, null).marketCap).toBeNull();
    const loss = { ...noQ, annual: noQ.annual.map((p) => ({ ...p, values: { ...p.values, epsDiluted: -1 } })), sharesOutstanding: null } as FundamentalsResponse;
    const v = valuationOf(loss, 40);
    expect(v.pe).toBeNull();
    expect(v.marketCap).toBeNull();
    expect(v.pb).toBeNull();
  });

  it("matches currencies", () => {
    expect(currenciesMatch("USD", "USD")).toBe(true);
    expect(currenciesMatch("USD", null)).toBe(true);
    expect(currenciesMatch("GBX", "USD")).toBe(false);
    expect(currenciesMatch(undefined, "USD")).toBe(false);
    expect(marketCapOf(10, 5)).toBe(50);
    expect(marketCapOf(10, null)).toBeNull();
  });

  it("works out ratios with growth against a year earlier", () => {
    const cols = ratiosFor(r.annual, 1);
    expect(cols[0]?.values[3]).toBeNull();
    expect(cols[2]?.label).toBe("FY2025");
    expect(cols[2]?.values[0]).toBeCloseTo(0.5);
    expect(cols[2]?.values[3]).toBeCloseTo(0.2);
    expect(cols[2]?.values[4]).toBeCloseTo(2 / 1.5 - 1);
    expect(cols[2]?.values[5]).toBeCloseTo(24 / 200);
    expect(cols[2]?.values[6]).toBeCloseTo(0.15);
    expect(growth(5, 0)).toBeNull();
    expect(growth(5, -1)).toBeNull();
  });

  it("lists statement rows and formats the fiscal year end", () => {
    expect(statementRows("CF").map((x) => x.label)).toEqual(["Operating cash flow", "Capex"]);
    expect(statementRows("BS").map((x) => x.label)).toContain("Cash");
    expect(fiscalYearEndText("0126")).toBe("26 Jan");
    expect(fiscalYearEndText("1231")).toBe("31 Dec");
    expect(fiscalYearEndText("x")).toBeNull();
    expect(fiscalYearEndText(null)).toBeNull();
  });
});
