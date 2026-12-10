const NY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});

/** New York wall clock at an instant, as if it were UTC (ms). */
function wallAsUtc(ms: number): number {
  const p = Object.fromEntries(NY.formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p["year"] as number, (p["month"] as number) - 1, p["day"] as number, p["hour"] as number, p["minute"] as number, p["second"] as number);
}

/** The instant at which New York's wall clock reads y-m-d hh:mm. */
function nyWallToInstant(y: number, m: number, d: number, hh: number, mm: number): number {
  const wall = Date.UTC(y, m, d, hh, mm);
  let guess = wall;
  for (let i = 0; i < 3; i++) guess = wall - (wallAsUtc(guess) - guess);
  return guess;
}

/**
 * The most recent weekday 16:30 New York time at or before `now`: the point after which a daily
 * history copy is out of date. Weekends roll back to Friday. Holidays are ignored.
 */
export function lastUsCloseBoundary(now: Date): Date {
  const today = new Date(wallAsUtc(now.getTime())); // NY date in its UTC fields
  for (let back = 0; back <= 7; back++) {
    const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - back));
    const dow = day.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const at = nyWallToInstant(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 16, 30);
    if (at <= now.getTime()) return new Date(at);
  }
  return new Date(now.getTime() - 7 * 86_400_000);
}
