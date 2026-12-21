import { describe, expect, it } from "vitest";
import type { ThesisMemo } from "../../thesis/types";
import { displayPrice, memoGroups, valuation } from "../valuation";

const memo: ThesisMemo = {
  memoId: "1", symbol: "AZN", createdBy: "analyst", createdAt: "2026-04-02T12:00:00Z",
  version: 2, stance: "short", conviction: 3, targetPrice: 90,
  snapshot: { price: 80, currency: "GBX", capturedAt: "2026-04-02T12:00:00Z" },
  baseCase: "", bullCase: "", bearCase: "", keyRisks: "", variantPerception: "", killCriteria: "",
};

describe("internal valuations", () => {
  it("uses newest creation date and keeps other memos for comparison", () => {
    const later = { ...memo, memoId: "2", createdAt: "2026-04-04T12:00:00Z", version: 1, targetPrice: null };
    const other = { ...memo, memoId: "3", symbol: "AZN2" };
    const groups = memoGroups([memo, other, later]);
    expect(groups.get("AZN")).toEqual([later, memo]);
    expect(groups.get("AZN2")).toEqual([other]);
  });

  it("uses raw price changes even on shorts, preserving pence", () => {
    expect(valuation(memo, { price: 100, currency: "GBX", name: null })).toMatchObject({ gap: -10, move: 25 });
    expect(displayPrice(100, "GBX")).toBe("GBX 100.00");
  });

  it("omits comparisons for missing, zero or mismatched quotes", () => {
    for (const quote of [undefined, { price: 1, currency: "GBP", name: null }, { price: 0, currency: "GBX", name: null }]) {
      expect(valuation(memo, quote)).toMatchObject({ gap: null, move: null });
    }
    expect(valuation({ ...memo, snapshot: null }, { price: 100, currency: "GBX", name: null }))
      .toMatchObject({ gap: null, move: null });
  });
});
