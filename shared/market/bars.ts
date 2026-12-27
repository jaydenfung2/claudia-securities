import type { Bar } from "@shared/api";

export type BarSize = "1D" | "1W" | "1M" | "3M";
export type RangeKey = "1W" | "1M" | "3M" | "6M" | "YTD" | "1Y" | "3Y" | "5Y" | "10Y" | "20Y" | "MAX";

const DAY_MS = 86_400_000;
const utc = (d: string): number => Date.parse(`${d}T00:00:00Z`);
const pad = (n: number): string => String(n).padStart(2, "0");

/** Bucket key for a date: ISO week by its Monday, calendar month, calendar quarter. */
function periodKey(date: string, size: Exclude<BarSize, "1D">): string {
  if (size === "1W") {
    const t = utc(date);
    const dow = (new Date(t).getUTCDay() + 6) % 7; // Monday = 0
    return new Date(t - dow * DAY_MS).toISOString().slice(0, 10);
  }
  const y = date.slice(0, 4);
  const m = Number(date.slice(5, 7));
  return size === "1M" ? `${y}-${pad(m)}` : `${y}-Q${Math.floor((m - 1) / 3) + 1}`;
}

/** Combine daily bars (oldest first) into weekly, monthly or quarterly bars. */
export function aggregateBars(bars: Bar[], size: BarSize): Bar[] {
  if (size === "1D") return bars;
  const out: Bar[] = [];
  let key: string | null = null;
  for (const b of bars) {
    const k = periodKey(b.date, size);
    const cur = out[out.length - 1];
    if (k !== key || !cur) {
      key = k;
      out.push({ ...b });
    } else {
      cur.date = b.date;
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume = cur.volume === null && b.volume === null ? null : (cur.volume ?? 0) + (b.volume ?? 0);
    }
  }
  return out;
}

/** Date shifted back by calendar months (day clamped to the month's length). */
function monthsBack(date: string, months: number): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7)) - 1;
  const d = Number(date.slice(8, 10));
  const total = y * 12 + m - months;
  const ny = Math.floor(total / 12);
  const nm = total - ny * 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${String(ny).padStart(4, "0")}-${pad(nm + 1)}-${pad(Math.min(d, last))}`;
}

const MONTHS: Partial<Record<RangeKey, number>> = {
  "1M": 1, "3M": 3, "6M": 6, "1Y": 12, "3Y": 36, "5Y": 60, "10Y": 120, "20Y": 240,
};

/** First date a range covers, or null for MAX. Fixed spans count back from the last bar. */
function rangeStart(last: string, range: RangeKey, today: string): string | null {
  if (range === "MAX") return null;
  if (range === "YTD") return `${today.slice(0, 4)}-01-01`;
  if (range === "1W") return new Date(utc(last) - 7 * DAY_MS).toISOString().slice(0, 10);
  return monthsBack(last, MONTHS[range] ?? 0);
}

/** Bars inside the range. */
export function sliceRange(bars: Bar[], range: RangeKey, today: string): Bar[] {
  const last = bars[bars.length - 1];
  if (!last) return [];
  const start = rangeStart(last.date, range, today);
  return start === null ? bars : bars.filter((b) => b.date >= start);
}

/** False when the history starts after the range start, so the range is not fully covered. */
export function rangeAvailable(bars: Bar[], range: RangeKey, today: string): boolean {
  const first = bars[0];
  const last = bars[bars.length - 1];
  if (!first || !last) return false;
  const start = rangeStart(last.date, range, today);
  return start === null || first.date <= start;
}

export interface RangeStats {
  first: number;
  last: number;
  change: number;
  changePct: number;
  high: number;
  low: number;
}

/** First and last close, change, and the high and low of the highs and lows. Null when empty. */
export function rangeStats(bars: Bar[]): RangeStats | null {
  const f = bars[0];
  const l = bars[bars.length - 1];
  if (!f || !l) return null;
  let high = -Infinity;
  let low = Infinity;
  for (const b of bars) {
    if (b.high > high) high = b.high;
    if (b.low < low) low = b.low;
  }
  const change = l.close - f.close;
  return { first: f.close, last: l.close, change, changePct: f.close === 0 ? 0 : (change / f.close) * 100, high, low };
}

/** Closes rebased so the first close equals `base`. */
export function rebase(bars: Bar[], base = 100): { date: string; value: number }[] {
  const f = bars[0];
  if (!f || f.close === 0) return [];
  return bars.map((b) => ({ date: b.date, value: (b.close / f.close) * base }));
}

/** Simple moving average, null for the first n-1 values. */
export function sma(values: number[], n: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  values.forEach((v, i) => {
    sum += v;
    if (i >= n) sum -= values[i - n] ?? 0;
    out.push(n > 0 && i >= n - 1 ? sum / n : null);
  });
  return out;
}

/**
 * Binary-searches sorted bars (oldest first) for the last close at or before `date`.
 * Returns null if no bar exists on or before `date`.
 */
export function lastCloseAtOrBefore(bars: readonly Bar[], date: string): number | null {
  let lo = 0;
  let hi = bars.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((bars[mid]?.date ?? "") <= date) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans >= 0 ? bars[ans]!.close : null;
}

/**
 * Convert OHLC with the FX close of the same date, or the latest earlier one. Bars before the
 * first rate are dropped. "divide" for GBX -> GBP style pair direction, "multiply" otherwise.
 */
export function convertBars(bars: Bar[], rates: Bar[], mode: "divide" | "multiply"): Bar[] {
  const out: Bar[] = [];
  let j = -1;
  for (const b of bars) {
    while (j + 1 < rates.length && (rates[j + 1]?.date ?? "") <= b.date) j++;
    const r = rates[j]?.close;
    if (j < 0 || r === undefined || r === 0) continue;
    const f = (v: number) => (mode === "divide" ? v / r : v * r);
    out.push({ ...b, open: f(b.open), high: f(b.high), low: f(b.low), close: f(b.close) });
  }
  return out;
}
