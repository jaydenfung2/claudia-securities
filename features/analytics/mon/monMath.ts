import type { Bar, Quote } from "@shared/api";
import type { MonRow, MoversBoard, TreemapItem, TreemapRect } from "./types";

export const PRESET_LISTS: Readonly<Record<string, readonly string[]>> = {
  Core: ["AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "BRK.B", "JPM"],
  "AI & Semis": ["NVDA", "AMD", "AVGO", "TSM", "ASML", "QCOM", "INTC", "MU"],
  Macro: ["SPY", "QQQ", "IWM", "TLT", "GLD", "USO", "UUP", "HYG"],
};

export const UNUSUAL_VOL_THRESHOLD = 1.5;
export const NEAR_52W_THRESHOLD_PCT = 5;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function worstAspectRatio(row: readonly { area: number }[], side: number): number {
  if (row.length === 0 || side <= 0) return Infinity;
  let sum = 0;
  let maxA = 0;
  let minA = Infinity;
  for (const r of row) {
    sum += r.area;
    if (r.area > maxA) maxA = r.area;
    if (r.area < minA) minA = r.area;
  }
  if (sum <= 0 || minA <= 0) return Infinity;
  const s2 = side * side;
  const sum2 = sum * sum;
  return Math.max((s2 * maxA) / sum2, sum2 / (s2 * minA));
}

/**
 * Squarified proportional treemap layout filling [0, 0, width, height] with
 * non-overlapping rectangles whose areas match each positive item's share of total value.
 */
export function layoutTreemap(items: TreemapItem[], width: number, height: number): TreemapRect[] {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return [];
  const valid = items
    .filter((it) => Number.isFinite(it.value) && it.value > 0)
    .sort((a, b) => b.value - a.value);
  if (valid.length === 0) return [];

  const totalValue = valid.reduce((acc, it) => acc + it.value, 0);
  const totalArea = width * height;
  const scaled = valid.map((item) => ({ item, area: (item.value / totalValue) * totalArea }));

  const out: TreemapRect[] = [];
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;

  const commitRow = (row: readonly { item: TreemapItem; area: number }[]) => {
    if (row.length === 0) return;
    const rowArea = row.reduce((acc, r) => acc + r.area, 0);
    if (w >= h) {
      const stripW = h > 0 ? rowArea / h : 0;
      let cy = y;
      for (const r of row) {
        const rh = stripW > 0 ? r.area / stripW : 0;
        out.push({
          ...r.item,
          x,
          y: cy,
          width: stripW,
          height: rh,
        });
        cy += rh;
      }
      x += stripW;
      w = Math.max(0, w - stripW);
    } else {
      const stripH = w > 0 ? rowArea / w : 0;
      let cx = x;
      for (const r of row) {
        const rw = stripH > 0 ? r.area / stripH : 0;
        out.push({
          ...r.item,
          x: cx,
          y,
          width: rw,
          height: stripH,
        });
        cx += rw;
      }
      y += stripH;
      h = Math.max(0, h - stripH);
    }
  };

  let row: { item: TreemapItem; area: number }[] = [];
  for (const node of scaled) {
    const shortSide = Math.min(w, h);
    if (row.length === 0) {
      row.push(node);
      continue;
    }
    const currentWorst = worstAspectRatio(row, shortSide);
    const nextWorst = worstAspectRatio([...row, node], shortSide);
    if (nextWorst <= currentWorst) {
      row.push(node);
    } else {
      commitRow(row);
      row = [node];
    }
  }
  commitRow(row);

  return out;
}

/**
 * Classifies monitor rows into gainers, losers, unusual volume, and 52-week high/low proximity lists.
 */
export function classifyMovers(rows: MonRow[]): MoversBoard {
  const gainers = rows
    .filter((r) => r.change1dPct !== null && Number.isFinite(r.change1dPct) && r.change1dPct > 0)
    .sort((a, b) => (b.change1dPct ?? 0) - (a.change1dPct ?? 0));

  const losers = rows
    .filter((r) => r.change1dPct !== null && Number.isFinite(r.change1dPct) && r.change1dPct < 0)
    .sort((a, b) => (a.change1dPct ?? 0) - (b.change1dPct ?? 0));

  const unusualVol = rows
    .filter((r) => r.relVolume !== null && Number.isFinite(r.relVolume) && r.relVolume >= UNUSUAL_VOL_THRESHOLD)
    .sort((a, b) => (b.relVolume ?? 0) - (a.relVolume ?? 0));

  const near52wHigh = rows
    .filter((r) => r.dist52wHighPct !== null && Number.isFinite(r.dist52wHighPct) && r.dist52wHighPct >= -NEAR_52W_THRESHOLD_PCT)
    .sort((a, b) => (b.dist52wHighPct ?? -Infinity) - (a.dist52wHighPct ?? -Infinity));

  const near52wLow = rows
    .filter((r) => r.dist52wLowPct !== null && Number.isFinite(r.dist52wLowPct) && r.dist52wLowPct <= NEAR_52W_THRESHOLD_PCT)
    .sort((a, b) => (a.dist52wLowPct ?? Infinity) - (b.dist52wLowPct ?? Infinity));

  return { gainers, losers, unusualVol, near52wHigh, near52wLow };
}

/**
 * Returns an SVG path string ("M x,y L x,y ...") representing a polyline sparkline fitted within [0, width] x [0, height].
 */
export function sparklinePath(values: number[], width: number, height: number): string {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return "";
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length === 0) return "";
  if (clean.length === 1) {
    const midY = round2(height / 2);
    return `M 0,${midY} L ${round2(width)},${midY}`;
  }

  let min = Infinity;
  let max = -Infinity;
  for (const v of clean) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const span = max - min;
  const stepX = width / (clean.length - 1);

  return clean
    .map((v, i) => {
      const px = round2(i * stepX);
      const py = span === 0 ? round2(height / 2) : round2(height - ((v - min) / span) * height);
      return `${i === 0 ? "M" : "L"} ${px},${py}`;
    })
    .join(" ");
}

export function pctChange(current: number | null, base: number | null): number | null {
  if (current === null || base === null || !Number.isFinite(current) || !Number.isFinite(base) || base === 0) {
    return null;
  }
  return ((current - base) / base) * 100;
}

function toNum(v: string | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Finds the latest close on or before the target YYYY-MM-DD date (bars sorted oldest first). */
function closeAtOrBefore(bars: readonly Bar[], targetDate: string): number | null {
  let result: number | null = null;
  for (const b of bars) {
    if (b.date <= targetDate) result = b.close;
    else break;
  }
  return result;
}

/** Builds a normalized MonRow from listing metadata, quote, optional daily bars (oldest first), and optional position value. */
export function buildMonRow(params: {
  symbol: string;
  listingId: string | null;
  name: string;
  currency: string;
  quote?: Quote;
  bars?: readonly Bar[];
  marketValue?: number | null;
}): MonRow {
  const { symbol, listingId, name, currency, quote, bars = [], marketValue = null } = params;
  const lastBar = bars.length > 0 ? bars[bars.length - 1] : undefined;
  const price = toNum(quote?.price) ?? lastBar?.close ?? null;
  const prevClose = toNum(quote?.previousClose) ?? (bars.length >= 2 ? (bars[bars.length - 2]?.close ?? null) : null);

  const change1dPct = pctChange(price, prevClose);
  const close5d = bars.length >= 6 ? (bars[bars.length - 6]?.close ?? null) : (bars[0]?.close ?? null);
  const change5dPct = bars.length >= 2 ? pctChange(price, close5d) : null;

  const close1m = bars.length >= 22 ? (bars[bars.length - 22]?.close ?? null) : null;
  const change1mPct = pctChange(price, close1m);

  const refYear = lastBar?.date.slice(0, 4) ?? new Date().toISOString().slice(0, 4);
  const ytdBase = closeAtOrBefore(bars, `${Number(refYear) - 1}-12-31`);
  const changeYtdPct = pctChange(price, ytdBase);

  const volume = toNum(quote?.detail?.volume) ?? lastBar?.volume ?? null;
  const recentVols = bars.slice(-20).map((b) => b.volume).filter((v): v is number => v !== null && v > 0);
  const fallbackAvgVol = recentVols.length > 0 ? recentVols.reduce((a, b) => a + b, 0) / recentVols.length : null;
  const avgVolume = toNum(quote?.detail?.averageVolume) ?? fallbackAvgVol;
  const relVolume = volume !== null && avgVolume !== null && avgVolume > 0 ? volume / avgVolume : null;

  const yearBars = bars.slice(-252);
  let barHigh: number | null = null;
  let barLow: number | null = null;
  for (const b of yearBars) {
    if (barHigh === null || b.high > barHigh) barHigh = b.high;
    if (barLow === null || b.low < barLow) barLow = b.low;
  }

  const week52High = toNum(quote?.detail?.week52High) ?? barHigh;
  const week52Low = toNum(quote?.detail?.week52Low) ?? barLow;
  const dist52wHighPct = pctChange(price, week52High);
  const dist52wLowPct = pctChange(price, week52Low);

  const sparkline = bars.slice(-20).map((b) => b.close);

  return {
    symbol,
    listingId,
    name,
    currency,
    price,
    prevClose,
    change1dPct,
    change5dPct,
    change1mPct,
    changeYtdPct,
    volume,
    avgVolume,
    relVolume,
    week52High,
    week52Low,
    dist52wHighPct,
    dist52wLowPct,
    marketValue,
    sparkline,
    stale: quote?.stale ?? false,
  };
}

export function fmtPct(v: number | null, digits = 2): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
}

export function fmtPrice(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return v.toFixed(2);
}

export function fmtVol(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)}B`;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

export function fmtRelVol(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return `${v.toFixed(2)}x`;
}
