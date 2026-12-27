const MINUS = "−";
const TZ = "Europe/London";

type Num = string | number;

function toNumber(v: Num): number {
  const n = typeof v === "number" ? v : Number(v.trim());
  if (!Number.isFinite(n)) throw new RangeError(`Not a finite number: ${String(v)}`);
  return n;
}

const nf = new Map<string, Intl.NumberFormat>();
function fmt(min: number, max: number): Intl.NumberFormat {
  const key = `${min}:${max}`;
  let f = nf.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en-GB", {
      minimumFractionDigits: min,
      maximumFractionDigits: max,
      useGrouping: true,
    });
    nf.set(key, f);
  }
  return f;
}

/** Format absolute value, returning [isNegative, text]. Negative zero after rounding is not negative. */
function fixed(value: Num, min: number, max: number): { neg: boolean; text: string } {
  const n = toNumber(value);
  const text = fmt(min, max).format(Math.abs(n));
  const isZero = /^[0.,]*$/.test(text);
  return { neg: n < 0 && !isZero, text };
}

export function formatMoney(value: Num, ccy: string): string {
  const { neg, text } = fixed(value, 2, 2);
  return `${neg ? MINUS : ""}${text} ${ccy}`;
}

export function formatMoneyShort(value: Num, ccy: string): string {
  const n = toNumber(value);
  const abs = Math.abs(n);
  const units: [number, string][] = [
    [1, ""],
    [1e3, "k"],
    [1e6, "m"],
    [1e9, "bn"],
  ];
  let i = 0;
  while (i < units.length - 1 && abs >= (units[i + 1]?.[0] ?? Infinity)) i++;
  // 999.999k rounds to 1000.00k: promote to the next unit up.
  const cur = units[i];
  const next = units[i + 1];
  if (cur && next && Math.round((abs / cur[0]) * 100) / 100 >= 1000) i++;
  const [size, suffix] = units[i] ?? [1, ""];
  const body = `${fmt(2, 2).format(abs / size)}${suffix}`;
  const isZero = /^[0.,]+[a-z]*$/.test(body);
  return `${n < 0 && !isZero ? MINUS : ""}${body} ${ccy}`;
}

export function formatPct(value: Num, opts: { signed?: boolean } = {}): string {
  const { neg, text } = fixed(value, 2, 2);
  const sign = neg ? MINUS : opts.signed ? "+" : "";
  return `${sign}${text}%`;
}

export function formatQty(value: Num): string {
  const { neg, text } = fixed(value, 0, 8);
  return `${neg ? MINUS : ""}${text}`;
}

export function formatPrice(value: Num, decimals: number): string {
  const { neg, text } = fixed(value, decimals, decimals);
  return `${neg ? MINUS : ""}${text}`;
}

function parseUtc(iso: string): Date {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new RangeError(`Invalid date: ${iso}`);
  return d;
}

const DATE_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ,
  hourCycle: "h23",
  day: "numeric",
  month: "short",
  year: "numeric",
});
const TIME_HM_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ,
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
});
const TIME_HMS_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ,
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const UK_YMD_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function parts(d: Date, f: Intl.DateTimeFormat): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of f.formatToParts(d)) out[p.type] = p.value;
  return out;
}

function datePart(iso: string): string {
  const p = parts(parseUtc(iso), DATE_FMT);
  // en-GB gives "Sept" for September; normalise to three letters.
  return `${p["day"]} ${(p["month"] ?? "").slice(0, 3)} ${p["year"]}`;
}

function timePart(iso: string, seconds: boolean): string {
  const p = parts(parseUtc(iso), seconds ? TIME_HMS_FMT : TIME_HM_FMT);
  return seconds ? `${p["hour"]}:${p["minute"]}:${p["second"]}` : `${p["hour"]}:${p["minute"]}`;
}

export function formatDate(isoUtc: string): string {
  return datePart(isoUtc);
}

export function formatTime(isoUtc: string): string {
  return `${timePart(isoUtc, false)} UK`;
}

export function formatTimestamp(isoUtc: string): string {
  return `${datePart(isoUtc)} ${timePart(isoUtc, true)} UK`;
}

/** Today's date in the UK as YYYY-MM-DD (the form for trade dates). */
export function todayUk(now: Date = new Date()): string {
  const p = parts(now, UK_YMD_FMT);
  return `${p["year"]}-${p["month"]}-${p["day"]}`;
}

/** A plain calendar date (YYYY-MM-DD) as "10 Dec 2026". Anything else comes back unchanged. */
export function formatDay(day: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? datePart(`${day}T12:00:00Z`) : day;
}
