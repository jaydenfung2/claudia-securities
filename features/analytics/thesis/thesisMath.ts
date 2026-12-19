import type { Stance, ThesisMemo, ThesisSnapshot } from "./types";

const MS_PER_DAY = 86_400_000;

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

/**
 * Percentage return from snapshotPrice to livePrice.
 * For "short" memos the sign is flipped so a falling stock yields a positive return.
 */
export function returnSinceSnapshotPct(
  snapshotPrice: number | null,
  livePrice: number | null,
  stance: Stance,
): number | null {
  if (
    snapshotPrice === null ||
    livePrice === null ||
    !Number.isFinite(snapshotPrice) ||
    !Number.isFinite(livePrice) ||
    snapshotPrice <= 0 ||
    livePrice < 0
  ) {
    return null;
  }
  const raw = ((livePrice - snapshotPrice) / snapshotPrice) * 100;
  return normalizeZero(stance === "short" ? -raw : raw);
}

/**
 * Percentage move from livePrice to targetPrice.
 */
export function upsideToTargetPct(
  livePrice: number | null,
  targetPrice: number | null,
): number | null {
  if (
    livePrice === null ||
    targetPrice === null ||
    !Number.isFinite(livePrice) ||
    !Number.isFinite(targetPrice) ||
    livePrice <= 0
  ) {
    return null;
  }
  return normalizeZero(((targetPrice - livePrice) / livePrice) * 100);
}

function parseIsoDayMs(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

/**
 * Whole calendar days from todayIso to expectedDate (negative when overdue).
 * Compares YYYY-MM-DD prefixes in UTC to avoid DST shifts.
 */
export function daysUntil(expectedDate: string, todayIso: string): number {
  const targetMs = parseIsoDayMs(expectedDate);
  const todayMs = parseIsoDayMs(todayIso);
  if (targetMs === null || todayMs === null) return Number.NaN;
  return normalizeZero(Math.round((targetMs - todayMs) / MS_PER_DAY));
}

export interface MemoFilter {
  stance?: string | null;
  symbol?: string | null;
  minConviction?: number | null;
}

/** Filters memos by optional stance, exact ticker symbol (case-insensitive), and minimum conviction. */
export function filterMemos(memos: readonly ThesisMemo[], filter: MemoFilter): ThesisMemo[] {
  const stance = filter.stance?.trim().toLowerCase() ?? "";
  const symbol = filter.symbol?.trim().toUpperCase() ?? "";
  const minConv = filter.minConviction ?? null;

  return memos.filter((m) => {
    if (stance && stance !== "all" && m.stance !== stance) return false;
    if (symbol && m.symbol.toUpperCase() !== symbol) return false;
    if (minConv !== null && Number.isFinite(minConv) && m.conviction < minConv) return false;
    return true;
  });
}

export function parseSnapshot(raw: string | null | undefined): ThesisSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const obj = parsed as Record<string, unknown>;
    const priceRaw = obj["price"];
    const price =
      priceRaw === null || priceRaw === undefined
        ? null
        : typeof priceRaw === "number" && Number.isFinite(priceRaw)
          ? priceRaw
          : null;
    const capturedAt = typeof obj["capturedAt"] === "string" ? obj["capturedAt"] : "";
    if (!capturedAt) return null;
    const currency = typeof obj["currency"] === "string" ? obj["currency"] : null;
    return { price, currency, capturedAt };
  } catch {
    return null;
  }
}

export function fmtSignedPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}%`;
}

export function fmtPx(value: number | null, currency?: string | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const prefix = currency === "USD" || !currency ? "$" : `${currency} `;
  return `${prefix}${value.toFixed(2)}`;
}
