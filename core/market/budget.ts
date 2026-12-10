/**
 * Provider credit guard (doc 05).
 * - Daily: provider_usage in D1, per UTC day, incremented by the credits actually spent.
 *   Calls stop at 95% of the daily limit.
 * - Per minute: a sliding 60 s window kept in this isolate (module state). It never allows more
 *   than the minute limit. A provider 429 fills the window.
 */
const PROVIDER = "twelvedata";
const DAILY_STOP = 0.95;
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

/** Credits that may be spent right now: the smaller of the minute room and the room below 95% of the day. */
export async function remainingCredits(db: D1Database, limits: BudgetLimits, now: Date): Promise<number> {
  const dailyRoom = Math.floor(limits.dailyLimit * DAILY_STOP) - (await usedToday(db, now));
  const minuteRoom = limits.minuteLimit - minuteUsed(now.getTime());
  return Math.max(0, Math.min(dailyRoom, minuteRoom));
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
): Promise<T> {
  if (wanted <= 0 || (await remainingCredits(db, limits, now)) < wanted) throw new BudgetExhausted();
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
