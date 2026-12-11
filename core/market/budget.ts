/**
 * Provider credit guard (doc 05).
 * - Daily: provider_usage in D1, per UTC day, incremented by the credits actually spent.
 *   Two lanes share the same total: live quote polling ("quotes") stops at 70% of the daily limit,
 *   page loads such as history and logos ("pages") at 95%, so pages never starve quotes.
 * - Per minute: a sliding 60 s window kept in this isolate (module state). It never allows more
 *   than the minute limit. A provider 429 fills the window.
 */
const PROVIDER = "twelvedata";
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

/** Test helper: forget the in-isolate minute window. */
export function resetMinuteWindow(): void {
  spends = [];
}

const utcDay = (now: Date): string => now.toISOString().slice(0, 10);

function minuteUsed(nowMs: number): number {
  spends = spends.filter((s) => s.at > nowMs - WINDOW_MS);
  return spends.reduce((sum, s) => sum + s.credits, 0);
}

export async function usedToday(db: D1Database, now: Date): Promise<number> {
  const row = await db
    .prepare("SELECT credits FROM provider_usage WHERE provider = ? AND day = ?")
    .bind(PROVIDER, utcDay(now))
    .first<{ credits: number }>();
  return row?.credits ?? 0;
}

/** Credits that may be spent right now in a lane: the smaller of the minute room and the room below the lane's daily cap. */
export async function remainingCredits(
  db: D1Database,
  limits: BudgetLimits,
  now: Date,
  lane: Lane = "pages",
): Promise<number> {
  const dailyRoom = Math.floor(limits.dailyLimit * DAILY_STOP[lane]) - (await usedToday(db, now));
  const minuteRoom = limits.minuteLimit - minuteUsed(now.getTime());
  return Math.max(0, Math.min(dailyRoom, minuteRoom));
}

/**
 * Seconds until `wanted` credits fit in the minute window (0 when they fit now), at least 1 otherwise.
 * Ignores the daily cap.
 */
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
 * Runs one provider call that is expected to cost `wanted` credits. The minute window is reserved
 * before the call (so parallel requests cannot overshoot) and corrected to the actual cost after.
 * D1 is incremented by the credits actually spent. Throws BudgetExhausted when there is not room.
 * A thrown provider error spends nothing, except that a rate_limited one fills the minute window.
 */
export async function spendCredits<T>(
  db: D1Database,
  limits: BudgetLimits,
  now: Date,
  wanted: number,
  run: () => Promise<{ value: T; credits: number }>,
  lane: Lane = "pages",
): Promise<T> {
  if (wanted <= 0 || (await remainingCredits(db, limits, now, lane)) < wanted) throw new BudgetExhausted();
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
    await db
      .prepare(
        `INSERT INTO provider_usage (provider, day, credits) VALUES (?, ?, ?)
         ON CONFLICT (provider, day) DO UPDATE SET credits = credits + excluded.credits`,
      )
      .bind(PROVIDER, utcDay(now), out.credits)
      .run();
  }
  return out.value;
}
