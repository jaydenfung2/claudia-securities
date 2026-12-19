import { describe, expect, it } from "vitest";
import { bollingerBands, drawdownPct, ema, macd, rollingVwap, rsi } from "../indicators";

const series = (vals: number[]) =>
  vals.map((close, i) => ({ date: `2026-01-${String(i + 1).padStart(2, "0")}`, close, volume: 1000 + i * 10 }));

describe("SEC GP technical indicators", () => {
  it("computes EMA seeded with SMA", () => {
    const out = ema([10, 12, 14, 16, 18], 3);
    expect(out[0]).toBeNull();
    expect(out[1]).toBeNull();
    expect(out[2]).toBeCloseTo(12, 6);
    expect(out[3]).toBeCloseTo(14, 6);
  });

  it("computes Bollinger Bands where flat prices have zero width", () => {
    const bb = bollingerBands(series(Array(25).fill(100)), 20, 2);
    expect(bb.middle).toHaveLength(6);
    expect(bb.upper[0]!.value).toBeCloseTo(100, 6);
    expect(bb.lower[0]!.value).toBeCloseTo(100, 6);
  });

  it("computes RSI within [0, 100] and equals 100 on strictly rising closes", () => {
    const rising = rsi(series(Array.from({ length: 20 }, (_, i) => 50 + i)), 14);
    expect(rising.length).toBeGreaterThan(0);
    expect(rising[0]!.value).toBe(100);
  });

  it("computes MACD and rolling VWAP", () => {
    const pts = series(Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 4) * 5 + i * 0.2));
    const m = macd(pts, 12, 26, 9);
    expect(m.length).toBeGreaterThan(0);
    expect(m[0]!.histogram).toBeCloseTo(m[0]!.macd - m[0]!.signal, 8);
    const v = rollingVwap(pts, 20);
    expect(v).toHaveLength(41);
  });

  it("computes drawdown % from running peak", () => {
    const dd = drawdownPct(series([100, 120, 90, 120]));
    expect(dd.map((d) => d.value)).toEqual([0, 0, -25, 0]);
  });
});
