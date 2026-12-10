import { describe, expect, it } from "vitest";
import type { Bar } from "@shared/api";
import { aggregateBars, convertBars, rangeAvailable, rangeStats, rebase, sliceRange, sma } from "./bars";

const bar = (date: string, o: number, h: number, l: number, c: number, volume: number | null = 10): Bar => ({
  date, open: o, high: h, low: l, close: c, volume,
});

describe("aggregateBars", () => {
  const days = [
    bar("2024-01-04", 1, 5, 0.5, 2, 10), // Thu
    bar("2024-01-05", 2, 6, 1, 3, 20), // Fri
    bar("2024-01-08", 3, 4, 2, 2.5, 30), // Mon, next week
    bar("2024-01-31", 2.5, 9, 2, 8, 5),
    bar("2024-02-01", 8, 8, 7, 7.5, 5),
    bar("2024-03-28", 7, 7, 1, 1.5, 5),
    bar("2024-04-02", 1.5, 2, 1, 2, 5),
  ];
  it("returns daily bars unchanged", () => {
    expect(aggregateBars(days, "1D")).toEqual(days);
  });
  it("groups weeks from Monday and keeps OHLC rules", () => {
    const w = aggregateBars(days, "1W");
    expect(w[0]).toEqual(bar("2024-01-05", 1, 6, 0.5, 3, 30));
    expect(w[1]?.date).toBe("2024-01-08");
    expect(w).toHaveLength(5);
  });
  it("puts Sunday-adjacent dates in the right ISO week", () => {
    const w = aggregateBars([bar("2024-03-31", 1, 1, 1, 1), bar("2024-04-01", 2, 2, 2, 2)], "1W");
    expect(w).toHaveLength(2);
  });
  it("groups calendar months", () => {
    const m = aggregateBars(days, "1M");
    expect(m.map((b) => b.date)).toEqual(["2024-01-31", "2024-02-01", "2024-03-28", "2024-04-02"]);
    expect(m[0]).toEqual(bar("2024-01-31", 1, 9, 0.5, 8, 65));
  });
  it("groups calendar quarters", () => {
    const q = aggregateBars(days, "3M");
    expect(q.map((b) => b.date)).toEqual(["2024-03-28", "2024-04-02"]);
    expect(q[0]).toMatchObject({ open: 1, high: 9, low: 0.5, close: 1.5, volume: 75 });
  });
  it("sums volume treating null as zero, null when all null", () => {
    const m = aggregateBars([bar("2024-01-02", 1, 1, 1, 1, null), bar("2024-01-03", 1, 1, 1, 1, 4)], "1M");
    expect(m[0]?.volume).toBe(4);
    const n = aggregateBars([bar("2024-01-02", 1, 1, 1, 1, null), bar("2024-01-03", 1, 1, 1, 1, null)], "1M");
    expect(n[0]?.volume).toBeNull();
  });
  it("handles empty input and does not mutate", () => {
    expect(aggregateBars([], "1M")).toEqual([]);
    const copy = JSON.stringify(days);
    aggregateBars(days, "1W");
    expect(JSON.stringify(days)).toBe(copy);
  });
});

describe("sliceRange / rangeAvailable", () => {
  const bars = [
    bar("2023-12-29", 1, 1, 1, 1),
    bar("2024-01-02", 1, 1, 1, 2),
    bar("2024-02-29", 1, 1, 1, 3),
    bar("2024-03-29", 1, 1, 1, 4),
  ];
  it("counts calendar spans back from the last bar", () => {
    expect(sliceRange(bars, "1M", "2024-03-29").map((b) => b.date)).toEqual(["2024-02-29", "2024-03-29"]);
    expect(sliceRange(bars, "3M", "2024-03-29").map((b) => b.date)).toEqual(bars.map((b) => b.date));
    expect(sliceRange(bars, "1W", "2024-03-29")).toHaveLength(1);
  });
  it("clamps month ends (31 Mar back one month is 29 Feb)", () => {
    const b = [bar("2024-02-29", 1, 1, 1, 1), bar("2024-03-31", 1, 1, 1, 1)];
    expect(sliceRange(b, "1M", "2024-03-31")).toHaveLength(2);
  });
  it("YTD starts 1 Jan of today's year, MAX keeps everything", () => {
    expect(sliceRange(bars, "YTD", "2024-03-30").map((b) => b.date)).toEqual(["2024-01-02", "2024-02-29", "2024-03-29"]);
    expect(sliceRange(bars, "MAX", "2024-03-30")).toEqual(bars);
    expect(sliceRange([], "1Y", "2024-03-30")).toEqual([]);
  });
  it("reports availability", () => {
    expect(rangeAvailable(bars, "3M", "2024-03-29")).toBe(true);
    expect(rangeAvailable(bars, "1Y", "2024-03-29")).toBe(false);
    expect(rangeAvailable(bars, "MAX", "2024-03-29")).toBe(true);
    expect(rangeAvailable(bars, "YTD", "2024-03-29")).toBe(true);
    expect(rangeAvailable(bars, "YTD", "2023-06-01")).toBe(false);
    expect(rangeAvailable([], "1W", "2024-03-29")).toBe(false);
  });
});

describe("rangeStats", () => {
  it("computes change from closes and extremes from high/low", () => {
    const s = rangeStats([bar("2024-01-01", 1, 5, 1, 10), bar("2024-01-02", 1, 12, 2, 15)]);
    expect(s).toEqual({ first: 10, last: 15, change: 5, changePct: 50, high: 12, low: 1 });
  });
  it("is null when empty", () => {
    expect(rangeStats([])).toBeNull();
  });
});

describe("rebase", () => {
  it("rebases closes to the first", () => {
    const r = rebase([bar("a", 0, 0, 0, 50), bar("b", 0, 0, 0, 75)]);
    expect(r).toEqual([{ date: "a", value: 100 }, { date: "b", value: 150 }]);
    expect(rebase([bar("a", 0, 0, 0, 50)], 1)[0]?.value).toBe(1);
    expect(rebase([])).toEqual([]);
  });
});

describe("sma", () => {
  it("is null until n values exist", () => {
    expect(sma([1, 2, 3, 4], 2)).toEqual([null, 1.5, 2.5, 3.5]);
    expect(sma([1, 2, 3], 3)).toEqual([null, null, 2]);
    expect(sma([1, 2], 5)).toEqual([null, null]);
    expect(sma([], 3)).toEqual([]);
  });
});

describe("convertBars", () => {
  const rates = [bar("2024-01-03", 0, 0, 0, 2), bar("2024-01-05", 0, 0, 0, 4)];
  const bars = [bar("2024-01-02", 8, 8, 8, 8), bar("2024-01-03", 8, 12, 4, 8), bar("2024-01-04", 8, 8, 8, 8), bar("2024-01-05", 8, 8, 8, 8)];
  it("divides using same-day or latest earlier rate and skips earlier bars", () => {
    const out = convertBars(bars, rates, "divide");
    expect(out.map((b) => b.date)).toEqual(["2024-01-03", "2024-01-04", "2024-01-05"]);
    expect(out[0]).toMatchObject({ open: 4, high: 6, low: 2, close: 4 });
    expect(out[1]?.close).toBe(4);
    expect(out[2]?.close).toBe(2);
  });
  it("multiplies and keeps volume", () => {
    const out = convertBars(bars, rates, "multiply");
    expect(out[0]).toMatchObject({ close: 16, volume: 10 });
  });
  it("returns nothing without rates", () => {
    expect(convertBars(bars, [], "divide")).toEqual([]);
  });
});
