import { getLocalData } from "../local/registry";

/**
 * Per-device Twelve Data credit guard. Same lanes as core/market/budget.ts: live quote polling
 * stops at 70% of the daily limit, page loads (history, logos) at 95%. The daily counter lives in
 * the device blob cache, per UTC day. The minute window is a sliding 60 s in memory.
 */
export type Lane = "quotes" | "pages";
const DAILY_STOP: Readonly<Record<Lane, number>> = { quotes: 0.7, pages: 0.95 };
const WINDOW_MS = 60_000;

export interface BudgetLimits {
  dailyLimit: number;
  minuteLimit: number;
}

export class BudgetExhausted extends Error {
  constructor() {
    super("Provider credit budget used up for now.");
  }
}

interface Spend {
  at: number;
  credits: number;
}
let spends: Spend[] = [];

export function resetMinuteWindow(): void {
  spends = [];
}

const utcDay = (now: Date): string => now.toISOString().slice(0, 10);
const usageKey = (now: Date): string => `usage/twelvedata/${utcDay(now)}.json`;

function minuteUsed(nowMs: number): number {
  spends = spends.filter((s) => s.at > nowMs - WINDOW_MS);
  return spends.reduce((sum, s) => sum + s.credits, 0);
}

export async function usedToday(now: Date): Promise<number> {
  const text = await getLocalData().blobs.get(usageKey(now));
  if (text === null) return 0;
  try {
    const v = JSON.parse(text) as { credits?: unknown };
    return typeof v.credits === "number" && v.credits > 0 ? v.credits : 0;
  } catch {
    return 0;
  }
}

/** Credits that may be spent right now in a lane. */
export async function remainingCredits(limits: BudgetLimits, now: Date, lane: Lane = "pages"): Promise<number> {
  const dailyRoom = Math.floor(limits.dailyLimit * DAILY_STOP[lane]) - (await usedToday(now));
  const minuteRoom = limits.minuteLimit - minuteUsed(now.getTime());
  return Math.max(0, Math.min(dailyRoom, minuteRoom));
}

/** Seconds until `wanted` credits fit in the minute window (0 when they fit now). Ignores the daily cap. */
export function secondsUntilMinuteRoom(limits: BudgetLimits, now: Date, wanted: number): number {
  const nowMs = now.getTime();
  let used = minuteUsed(nowMs);
  if (used + wanted <= limits.minuteLimit) return 0;
  for (const s of [...spends].sort((a, b) => a.at - b.at)) {
    used -= s.credits;
    if (used + wanted <= limits.minuteLimit) return Math.max(1, Math.ceil((s.at + WINDOW_MS - nowMs) / 1000));
  }
  return Math.max(1, Math.ceil(WINDOW_MS / 1000));
}

/** Treat this minute as used up (the provider said 429). */
export function markRateLimited(limits: BudgetLimits, now: Date): void {
  spends.push({ at: now.getTime(), credits: limits.minuteLimit });
}

/**
 * Runs one provider call expected to cost `wanted` credits. The minute window is reserved before
 * the call and corrected to the actual cost after; the day counter is incremented by what was spent.
 * Throws BudgetExhausted when there is no room. A thrown provider error spends nothing, except a
 * rate_limited one fills the minute window.
 */
export async function spendCredits<T>(
  limits: BudgetLimits,
  now: Date,
  wanted: number,
  run: () => Promise<{ value: T; credits: number }>,
  lane: Lane = "pages",
): Promise<T> {
  if (wanted <= 0 || (await remainingCredits(limits, now, lane)) < wanted) throw new BudgetExhausted();
  const reservation: Spend = { at: now.getTime(), credits: wanted };
  spends.push(reservation);
  let out: { value: T; credits: number };
  try {
    out = await run();
  } catch (e) {
    reservation.credits = 0;
    if ((e as { kind?: string }).kind === "rate_limited") markRateLimited(limits, now);
    throw e;
  }
  reservation.credits = out.credits;
  if (out.credits > 0) {
    const total = (await usedToday(now)) + out.credits;
    await getLocalData().blobs.put(usageKey(now), JSON.stringify({ credits: total }));
  }
  return out.value;
}
