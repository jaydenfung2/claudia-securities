import { describe, expect, it } from "vitest";
import { buildMonRow, classifyMovers, layoutTreemap, sparklinePath } from "../monMath";
import type { MonRow, TreemapItem, TreemapRect } from "../types";

function overlaps(a: TreemapRect, b: TreemapRect): boolean {
  const eps = 1e-6;
  const xOverlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const yOverlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return xOverlap > eps && yOverlap > eps;
}

describe("layoutTreemap", () => {
  it("returns empty array for empty input or non-positive bounds", () => {
    const items: TreemapItem[] = [{ symbol: "AAPL", value: 100, changePct: 1.2 }];
    expect(layoutTreemap([], 400, 200)).toEqual([]);
    expect(layoutTreemap(items, 0, 200)).toEqual([]);
    expect(layoutTreemap(items, 400, -10)).toEqual([]);
  });

  it("filters non-positive and non-finite values", () => {
    const rects = layoutTreemap(
      [
        { symbol: "GOOD", value: 50, changePct: 2 },
        { symbol: "ZERO", value: 0, changePct: 0 },
        { symbol: "NEG", value: -10, changePct: -1 },
        { symbol: "NAN", value: Number.NaN, changePct: null },
      ],
      200,
      100,
    );
    expect(rects).toHaveLength(1);
    expect(rects[0]?.symbol).toBe("GOOD");
    expect(rects[0]?.width).toBeCloseTo(200, 5);
    expect(rects[0]?.height).toBeCloseTo(100, 5);
  });

  it("produces non-overlapping proportional rectangles filling the viewport", () => {
    const width = 800;
    const height = 400;
    const items: TreemapItem[] = [
      { symbol: "AAPL", value: 300, changePct: 1.5 },
      { symbol: "MSFT", value: 250, changePct: -0.4 },
      { symbol: "NVDA", value: 200, changePct: 3.2 },
      { symbol: "AMZN", value: 150, changePct: 0.2 },
      { symbol: "META", value: 100, changePct: -2.1 },
    ];
    const totalVal = items.reduce((acc, i) => acc + i.value, 0);
    const totalArea = width * height;

    const rects = layoutTreemap(items, width, height);
    expect(rects).toHaveLength(items.length);

    const areaSum = rects.reduce((acc, r) => acc + r.width * r.height, 0);
    expect(areaSum).toBeCloseTo(totalArea, 3);

    for (const r of rects) {
      expect(r.x).toBeGreaterThanOrEqual(-1e-6);
      expect(r.y).toBeGreaterThanOrEqual(-1e-6);
      expect(r.x + r.width).toBeLessThanOrEqual(width + 1e-6);
      expect(r.y + r.height).toBeLessThanOrEqual(height + 1e-6);
      expect(r.width * r.height).toBeCloseTo((r.value / totalVal) * totalArea, 3);
    }

    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!;
        const b = rects[j]!;
        expect(overlaps(a, b)).toBe(false);
      }
    }
  });
});

function makeRow(overrides: Partial<MonRow> & { symbol: string }): MonRow {
  return {
    listingId: `XNAS:${overrides.symbol}`,
    name: overrides.symbol,
    currency: "USD",
    price: 100,
    prevClose: 100,
    change1dPct: 0,
    change5dPct: null,
    change1mPct: null,
    changeYtdPct: null,
    volume: 1_000_000,
    avgVolume: 1_000_000,
    relVolume: 1,
    week52High: 120,
    week52Low: 80,
    dist52wHighPct: -16.67,
    dist52wLowPct: 25,
    marketValue: null,
    sparkline: [],
    stale: false,
    ...overrides,
  };
}

describe("classifyMovers", () => {
  it("buckets and sorts gainers, losers, unusual volume, and 52W extremes", () => {
    const rows: MonRow[] = [
      makeRow({ symbol: "UP1", change1dPct: 1.5, relVolume: 1.1 }),
      makeRow({ symbol: "UP2", change1dPct: 4.2, relVolume: 2.3, dist52wHighPct: -1.2 }),
      makeRow({ symbol: "DN1", change1dPct: -0.8, relVolume: 1.6 }),
      makeRow({ symbol: "DN2", change1dPct: -3.9, dist52wLowPct: 2.5 }),
      makeRow({ symbol: "FLAT", change1dPct: 0, dist52wHighPct: -4.9, dist52wLowPct: 4.8 }),
      makeRow({ symbol: "NULLS", change1dPct: null, relVolume: null, dist52wHighPct: null, dist52wLowPct: null }),
    ];

    const board = classifyMovers(rows);
    expect(board.gainers.map((r) => r.symbol)).toEqual(["UP2", "UP1"]);
    expect(board.losers.map((r) => r.symbol)).toEqual(["DN2", "DN1"]);
    expect(board.unusualVol.map((r) => r.symbol)).toEqual(["UP2", "DN1"]);
    expect(board.near52wHigh.map((r) => r.symbol)).toEqual(["UP2", "FLAT"]);
    expect(board.near52wLow.map((r) => r.symbol)).toEqual(["DN2", "FLAT"]);
  });
});

describe("sparklinePath", () => {
  it("handles empty and invalid dimensions", () => {
    expect(sparklinePath([], 68, 18)).toBe("");
    expect(sparklinePath([1, 2, 3], 0, 18)).toBe("");
    expect(sparklinePath([1, 2, 3], 68, 0)).toBe("");
  });

  it("draws a flat line for single-value or constant series", () => {
    expect(sparklinePath([42], 68, 18)).toBe("M 0,9 L 68,9");
    expect(sparklinePath([10, 10, 10], 68, 18)).toBe("M 0,9 L 34,9 L 68,9");
  });

  it("maps min to height and max to 0 within viewport bounds", () => {
    const path = sparklinePath([10, 15, 20], 100, 20);
    expect(path).toBe("M 0,20 L 50,10 L 100,0");
  });
});

describe("buildMonRow", () => {
  it("computes multi-horizon returns and 52W distances from quote and bars", () => {
    const bars = Array.from({ length: 30 }, (_, i) => ({
      date: `2026-01-${String(i + 1).padStart(2, "0")}`,
      open: 100 + i,
      high: 102 + i,
      low: 99 + i,
      close: 100 + i,
      volume: 1000,
    }));
    const row = buildMonRow({
      symbol: "AAPL",
      listingId: "XNAS:AAPL",
      name: "Apple Inc",
      currency: "USD",
      bars,
      quote: {
        price: "130",
        previousClose: "125",
        currency: "USD",
        asOf: "2026-01-30T21:00:00Z",
        source: "twelvedata",
        marketOpen: false,
        stale: false,
        detail: {
          open: "126",
          high: "131",
          low: "125",
          volume: "2000",
          averageVolume: "1000",
          week52High: "130",
          week52Low: "100",
        },
      },
    });
    expect(row.change1dPct).toBeCloseTo(4, 4);
    expect(row.relVolume).toBeCloseTo(2, 4);
    expect(row.dist52wHighPct).toBeCloseTo(0, 4);
    expect(row.dist52wLowPct).toBeCloseTo(30, 4);
    expect(row.sparkline).toHaveLength(20);
    expect(row.change5dPct).not.toBeNull();
    expect(row.change1mPct).not.toBeNull();
  });
});
