import { describe, expect, it } from "vitest";
import {
  buildShadowRows,
  computeShadowReturn,
  computeUpsidePct,
  groupItemsByStage,
  nextActiveStage,
  parsePositivePrice,
  prevActiveStage,
  summarizeShadow,
} from "../ideaLib";
import type { IdeaItem } from "../types";

function makeIdea(overrides: Partial<IdeaItem> = {}): IdeaItem {
  return {
    ideaId: "ida_1",
    symbol: "NVDA",
    title: "Test idea",
    direction: "long",
    stage: "passed",
    conviction: 3,
    entryPrice: "100",
    targetPrice: "130",
    passedPrice: "100",
    passedAt: "2026-01-10T10:00:00Z",
    ownerInitials: "JF",
    thesisSummary: "",
    archivedAt: null,
    createdBy: "JF",
    updatedBy: "JF",
    createdAt: "2026-01-01T10:00:00Z",
    updatedAt: "2026-01-10T10:00:00Z",
    version: 1,
    ...overrides,
  };
}

describe("ideaLib", () => {
  it("computes directional upside for long and short ideas", () => {
    expect(computeUpsidePct("long", "100", "125")).toBeCloseTo(25, 6);
    expect(computeUpsidePct("short", "100", "80")).toBeCloseTo(20, 6);
    expect(computeUpsidePct("short", "100", "110")).toBeCloseTo(-10, 6);
    expect(computeUpsidePct("long", null, "125")).toBeNull();
    expect(computeUpsidePct("long", "0", "125")).toBeNull();
  });

  it("navigates active pipeline stages correctly", () => {
    expect(nextActiveStage("sourcing")).toBe("screen");
    expect(nextActiveStage("ic_ready")).toBe("approved");
    expect(nextActiveStage("approved")).toBeNull();
    expect(nextActiveStage("passed")).toBeNull();
    expect(prevActiveStage("sourcing")).toBeNull();
    expect(prevActiveStage("deep_dive")).toBe("screen");
  });

  it("validates positive decimal prices", () => {
    expect(parsePositivePrice("123.45")).toBe("123.45");
    expect(parsePositivePrice("  0.01 ")).toBe("0.01");
    expect(parsePositivePrice("0")).toBeNull();
    expect(parsePositivePrice("-10")).toBeNull();
    expect(parsePositivePrice("abc")).toBeNull();
    expect(parsePositivePrice("")).toBeNull();
  });

  it("computes shadow returns and outcomes for longs and shorts", () => {
    // Passed long that dropped 20% -> Good pass (+20% pass alpha)
    const longDrop = computeShadowReturn("long", 100, 80);
    expect(longDrop.stockReturnPct).toBeCloseTo(-20, 6);
    expect(longDrop.ideaReturnPct).toBeCloseTo(-20, 6);
    expect(longDrop.passAlphaPct).toBeCloseTo(20, 6);
    expect(longDrop.outcome).toBe("good_pass");

    // Passed long that rallied 30% -> Missed winner (-30% pass alpha)
    const longRally = computeShadowReturn("long", 100, 130);
    expect(longRally.ideaReturnPct).toBeCloseTo(30, 6);
    expect(longRally.passAlphaPct).toBeCloseTo(-30, 6);
    expect(longRally.outcome).toBe("missed_winner");

    // Passed short whose stock rallied 15% -> Good pass (short would have lost 15%)
    const shortRally = computeShadowReturn("short", 100, 115);
    expect(shortRally.stockReturnPct).toBeCloseTo(15, 6);
    expect(shortRally.ideaReturnPct).toBeCloseTo(-15, 6);
    expect(shortRally.passAlphaPct).toBeCloseTo(15, 6);
    expect(shortRally.outcome).toBe("good_pass");

    // Passed short whose stock fell 25% -> Missed winner (short would have gained 25%)
    const shortDrop = computeShadowReturn("short", 100, 75);
    expect(shortDrop.ideaReturnPct).toBeCloseTo(25, 6);
    expect(shortDrop.passAlphaPct).toBeCloseTo(-25, 6);
    expect(shortDrop.outcome).toBe("missed_winner");

    // Missing price -> pending
    const pending = computeShadowReturn("long", 100, null);
    expect(pending.outcome).toBe("pending");
    expect(pending.passAlphaPct).toBeNull();
  });

  it("summarizes shadow hit rate, average return, and alpha with entry fallback", () => {
    const items = [
      makeIdea({ ideaId: "ida_a", symbol: "AAA", direction: "long", passedPrice: "100" }),
      makeIdea({ ideaId: "ida_b", symbol: "BBB", direction: "short", passedPrice: null, entryPrice: "50" }),
      makeIdea({ ideaId: "ida_c", symbol: "CCC", direction: "long", passedPrice: "200" }),
      makeIdea({ ideaId: "ida_d", symbol: "DDD", direction: "long", passedPrice: "100" }), // unpriced
    ];
    const rows = buildShadowRows(items, {
      AAA: { symbol: "AAA", price: 80, currency: "USD", source: "cboe", asOf: "2026-02-01T00:00:00Z" }, // good +20
      BBB: { symbol: "BBB", price: 60, currency: "USD", source: "cboe", asOf: "2026-02-01T00:00:00Z" }, // good +20
      CCC: { symbol: "CCC", price: 240, currency: "USD", source: "cboe", asOf: "2026-02-01T00:00:00Z" }, // miss -20
    });
    expect(rows[1]?.refSource).toBe("entry_price");
    expect(rows[1]?.outcome).toBe("good_pass");
    expect(rows[3]?.outcome).toBe("pending");

    const summary = summarizeShadow(rows);
    expect(summary.trackedCount).toBe(4);
    expect(summary.pricedCount).toBe(3);
    expect(summary.goodPassCount).toBe(2);
    expect(summary.missedWinnerCount).toBe(1);
    expect(summary.hitRatePct).toBeCloseTo((2 / 3) * 100, 5);
    expect(summary.avgPassAlphaPct).toBeCloseTo((20 + 20 - 20) / 3, 5);
    expect(summary.avgIdeaReturnPct).toBeCloseTo((-20 - 20 + 20) / 3, 5);
    expect(summary.worstMiss?.item.symbol).toBe("CCC");
  });

  it("groups items cleanly by stage", () => {
    const grouped = groupItemsByStage([
      makeIdea({ ideaId: "1", stage: "sourcing" }),
      makeIdea({ ideaId: "2", stage: "sourcing" }),
      makeIdea({ ideaId: "3", stage: "approved" }),
    ]);
    expect(grouped.sourcing).toHaveLength(2);
    expect(grouped.approved).toHaveLength(1);
    expect(grouped.passed).toHaveLength(0);
  });
});
