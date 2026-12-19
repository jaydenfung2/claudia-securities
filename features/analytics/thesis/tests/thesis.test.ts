import { describe, expect, it } from "vitest";
import {
  daysUntil,
  filterMemos,
  fmtPx,
  fmtSignedPct,
  parseSnapshot,
  returnSinceSnapshotPct,
  upsideToTargetPct,
} from "../thesisMath";
import type { ThesisMemo } from "../types";

const sampleMemos: ThesisMemo[] = [
  {
    memoId: "thm_1",
    symbol: "NVDA",
    stance: "long",
    conviction: 5,
    targetPrice: 180,
    bullCase: "",
    baseCase: "",
    bearCase: "",
    variantPerception: "",
    keyRisks: "",
    killCriteria: "",
    snapshot: { price: 120, currency: "USD", capturedAt: "2026-12-01T00:00:00Z" },
    createdBy: "JF",
    createdAt: "2026-12-01T00:00:00Z",
    version: 1,
  },
  {
    memoId: "thm_2",
    symbol: "INTC",
    stance: "short",
    conviction: 4,
    targetPrice: 18,
    bullCase: "",
    baseCase: "",
    bearCase: "",
    variantPerception: "",
    keyRisks: "",
    killCriteria: "",
    snapshot: { price: 25, currency: "USD", capturedAt: "2026-12-02T00:00:00Z" },
    createdBy: "JF",
    createdAt: "2026-12-02T00:00:00Z",
    version: 1,
  },
  {
    memoId: "thm_3",
    symbol: "AAPL",
    stance: "watch",
    conviction: 2,
    targetPrice: null,
    bullCase: "",
    baseCase: "",
    bearCase: "",
    variantPerception: "",
    keyRisks: "",
    killCriteria: "",
    snapshot: null,
    createdBy: "VW",
    createdAt: "2026-12-03T00:00:00Z",
    version: 1,
  },
];

describe("THESIS math helpers", () => {
  it("computes returnSinceSnapshotPct and flips sign for shorts", () => {
    expect(returnSinceSnapshotPct(100, 125, "long")).toBeCloseTo(25);
    expect(returnSinceSnapshotPct(100, 80, "long")).toBeCloseTo(-20);
    expect(returnSinceSnapshotPct(100, 80, "short")).toBeCloseTo(20);
    expect(returnSinceSnapshotPct(100, 115, "short")).toBeCloseTo(-15);
    expect(returnSinceSnapshotPct(100, 100, "short")).toBe(0);
    expect(returnSinceSnapshotPct(100, 110, "watch")).toBeCloseTo(10);
    expect(returnSinceSnapshotPct(null, 100, "long")).toBeNull();
    expect(returnSinceSnapshotPct(100, null, "long")).toBeNull();
    expect(returnSinceSnapshotPct(0, 100, "long")).toBeNull();
    expect(returnSinceSnapshotPct(-10, 100, "long")).toBeNull();
  });

  it("computes upsideToTargetPct safely", () => {
    expect(upsideToTargetPct(100, 140)).toBeCloseTo(40);
    expect(upsideToTargetPct(100, 75)).toBeCloseTo(-25);
    expect(upsideToTargetPct(100, 100)).toBe(0);
    expect(upsideToTargetPct(0, 100)).toBeNull();
    expect(upsideToTargetPct(null, 100)).toBeNull();
    expect(upsideToTargetPct(100, null)).toBeNull();
  });

  it("computes calendar daysUntil across dates", () => {
    expect(daysUntil("2026-12-25", "2026-12-19")).toBe(6);
    expect(daysUntil("2026-12-19", "2026-12-19")).toBe(0);
    expect(daysUntil("2026-12-15", "2026-12-19")).toBe(-4);
    expect(daysUntil("2027-01-02T14:30:00Z", "2026-12-30")).toBe(3);
    expect(Number.isNaN(daysUntil("bad-date", "2026-12-19"))).toBe(true);
    expect(Number.isNaN(daysUntil("2026-02-30", "2026-02-01"))).toBe(true);
  });

  it("filters memos by stance, symbol, and minimum conviction", () => {
    expect(filterMemos(sampleMemos, {})).toHaveLength(3);
    expect(filterMemos(sampleMemos, { stance: "long" }).map((m) => m.symbol)).toEqual(["NVDA"]);
    expect(filterMemos(sampleMemos, { stance: "ALL" })).toHaveLength(3);
    expect(filterMemos(sampleMemos, { symbol: "intc" }).map((m) => m.memoId)).toEqual(["thm_2"]);
    expect(filterMemos(sampleMemos, { minConviction: 4 }).map((m) => m.symbol)).toEqual(["NVDA", "INTC"]);
    expect(filterMemos(sampleMemos, { stance: "short", symbol: "NVDA" })).toEqual([]);
  });

  it("parses snapshots and formats display strings", () => {
    expect(parseSnapshot(JSON.stringify({ price: 123.45, currency: "USD", capturedAt: "2026-12-01T00:00:00Z" }))).toEqual({
      price: 123.45,
      currency: "USD",
      capturedAt: "2026-12-01T00:00:00Z",
    });
    expect(parseSnapshot("{not-json")).toBeNull();
    expect(parseSnapshot(null)).toBeNull();
    expect(fmtSignedPct(12.34)).toBe("+12.3%");
    expect(fmtSignedPct(-4.56)).toBe("-4.6%");
    expect(fmtSignedPct(null)).toBe("—");
    expect(fmtPx(150.5, "USD")).toBe("$150.50");
    expect(fmtPx(150.5, "GBP")).toBe("GBP 150.50");
    expect(fmtPx(null)).toBe("—");
  });
});
