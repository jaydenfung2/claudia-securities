import type { Bar, Quote } from "@shared/api";
import { cmp, div, formatDecimal, mul, parseDecimal, round, sub, type Decimal, ZERO } from "@shared/decimal";

const MINUS = "−";

/** parseDecimal that returns null for bad or missing text. */
export function dec(text: string | null | undefined): Decimal | null {
  if (text === null || text === undefined) return null;
  try {
    return parseDecimal(text);
  } catch {
    return null;
  }
}

/** Day change and percent change of a price against the previous close, as decimal strings. */
export function changeOf(price: string, previousClose: string | null): { change: string; pct: string } | null {
  const p = dec(price);
  const c = dec(previousClose);
  if (!p || !c || cmp(c, ZERO) === 0) return null;
  const change = sub(p, c);
  const pct = round(div(mul(change, parseDecimal("100")), c, 6), 2);
  return { change: formatDecimal(change), pct: formatDecimal(pct) };
}

/** "+1.2%" or "−1.2%" with the given decimals. */
export function signedPct(n: number, dp = 1): string {
  const text = `${Math.abs(n).toFixed(dp)}%`;
  if (n > 0) return `+${text}`;
  return n < 0 && Number(Math.abs(n).toFixed(dp)) !== 0 ? `${MINUS}${text}` : text;
}

/** A chart price as text: 2 decimals, 4 under 1. */
export function fmtPx(n: number): string {
  const dp = Math.abs(n) < 1 ? 4 : 2;
  const text = Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: dp, maximumFractionDigits: dp });
  return n < 0 ? `${MINUS}${text}` : text;
}

/** Whole weekdays after `from` up to and including `to` (YYYY-MM-DD). A rough count of UK trading days. */
export function weekdaysBetween(from: string, to: string): number {
  let n = 0;
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`) + 86_400_000; t <= end; t += 86_400_000) {
    const d = new Date(t).getUTCDay();
    if (d !== 0 && d !== 6) n++;
  }
  return n;
}

/**
 * Daily history with today's live quote on the end. A quote dated after the last bar adds a bar.
 * A quote on the last bar's date while its market is open replaces that bar's close, high and low.
 * With no history at all the quote becomes the single bar.
 */
export function withLiveBar(bars: Bar[], quote: Quote | undefined): Bar[] {
  if (!quote) return bars;
  const close = Number(quote.price);
  if (!Number.isFinite(close) || close <= 0) return bars;
  const date = quote.asOf.slice(0, 10);
  const last = bars[bars.length - 1];
  const num = (t: string | null | undefined, fallback: number): number => {
    const n = t === null || t === undefined ? NaN : Number(t);
    return Number.isFinite(n) ? n : fallback;
  };
  const d = quote.detail ?? null;
  if (!last || date > last.date) {
    const open = num(d?.open, close);
    const volume = d?.volume != null && Number.isFinite(Number(d.volume)) ? Number(d.volume) : null;
    return [
      ...bars,
      { date, open, high: Math.max(num(d?.high, close), close, open), low: Math.min(num(d?.low, close), close, open), close, volume },
    ];
  }
  if (date === last.date && quote.marketOpen === true) {
    const volume = d?.volume != null && Number.isFinite(Number(d.volume)) ? Number(d.volume) : last.volume;
    return [
      ...bars.slice(0, -1),
      { ...last, close, high: Math.max(last.high, num(d?.high, close), close), low: Math.min(last.low, num(d?.low, close), close), volume },
    ];
  }
  return bars;
}
