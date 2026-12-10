/**
 * Exact decimal arithmetic on scaled BigInt, for booked amounts (doc 03: no
 * floating point). A Decimal is `units / 10^scale`. Add, subtract and multiply
 * are exact; only `div` and `round` lose digits, and only where the caller
 * states how many decimal places to keep. Rounding is half away from zero.
 */
export interface Decimal {
  readonly units: bigint;
  readonly scale: number;
}

const PATTERN = /^([+-])?(\d+)(?:\.(\d+))?$/;
const TEN = 10n;

const pow10 = (n: number): bigint => TEN ** BigInt(n);

/** Parses plain decimal text such as "12", "-0.5", "100.2500". No exponents, no spaces. */
export function parseDecimal(text: string): Decimal {
  const m = PATTERN.exec(text);
  if (!m) throw new RangeError(`Not a decimal: ${JSON.stringify(text)}`);
  const frac = m[3] ?? "";
  const units = BigInt(`${m[2] ?? "0"}${frac}`);
  return { units: m[1] === "-" ? -units : units, scale: frac.length };
}

export const ZERO: Decimal = { units: 0n, scale: 0 };

/** Brings both operands to the larger scale. */
function align(a: Decimal, b: Decimal): [bigint, bigint, number] {
  if (a.scale === b.scale) return [a.units, b.units, a.scale];
  if (a.scale > b.scale) return [a.units, b.units * pow10(a.scale - b.scale), a.scale];
  return [a.units * pow10(b.scale - a.scale), b.units, b.scale];
}

export function add(a: Decimal, b: Decimal): Decimal {
  const [x, y, scale] = align(a, b);
  return { units: x + y, scale };
}

export function sub(a: Decimal, b: Decimal): Decimal {
  const [x, y, scale] = align(a, b);
  return { units: x - y, scale };
}

export function mul(a: Decimal, b: Decimal): Decimal {
  return { units: a.units * b.units, scale: a.scale + b.scale };
}

export function neg(a: Decimal): Decimal {
  return { units: -a.units, scale: a.scale };
}

export function abs(a: Decimal): Decimal {
  return a.units < 0n ? neg(a) : a;
}

export const isZero = (a: Decimal): boolean => a.units === 0n;

/** -1, 0 or 1. */
export function sign(a: Decimal): -1 | 0 | 1 {
  return a.units < 0n ? -1 : a.units > 0n ? 1 : 0;
}

export function cmp(a: Decimal, b: Decimal): -1 | 0 | 1 {
  const [x, y] = align(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Integer division of n by d (d > 0) rounding half away from zero. */
function divRound(n: bigint, d: bigint): bigint {
  const negative = n < 0n;
  const abs = negative ? -n : n;
  const q = abs / d;
  const r = abs % d;
  const rounded = r * 2n >= d ? q + 1n : q;
  return negative ? -rounded : rounded;
}

/** Rounds to `dp` decimal places (half away from zero). Never increases the scale. */
export function round(a: Decimal, dp: number): Decimal {
  if (!Number.isInteger(dp) || dp < 0) throw new RangeError("dp must be a non-negative integer");
  if (a.scale <= dp) return a;
  return { units: divRound(a.units, pow10(a.scale - dp)), scale: dp };
}

/** a / b rounded to `dp` decimal places. Throws on division by zero. */
export function div(a: Decimal, b: Decimal, dp: number): Decimal {
  if (b.units === 0n) throw new RangeError("Division by zero");
  if (!Number.isInteger(dp) || dp < 0) throw new RangeError("dp must be a non-negative integer");
  // (a.units / 10^a.scale) / (b.units / 10^b.scale) * 10^dp
  //   = a.units * 10^(b.scale + dp) / (b.units * 10^a.scale)
  let n = a.units * pow10(b.scale + dp);
  let d = b.units * pow10(a.scale);
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  return { units: divRound(n, d), scale: dp };
}

/** Canonical text: no trailing zeros, no "-0", no exponent. */
export function formatDecimal(a: Decimal): string {
  if (a.units === 0n) return "0";
  const negative = a.units < 0n;
  let digits = (negative ? -a.units : a.units).toString();
  let scale = a.scale;
  while (scale > 0 && digits.endsWith("0")) {
    digits = digits.slice(0, -1);
    scale -= 1;
  }
  let text: string;
  if (scale === 0) text = digits;
  else {
    digits = digits.padStart(scale + 1, "0");
    text = `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  }
  return negative ? `-${text}` : text;
}
