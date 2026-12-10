import { formatPrice, formatQty } from "@shared/format";

export type AmountKind = "money" | "qty" | "price";

/** Decimal places in a decimal string, "412.350" -> 3. */
function fractionDigits(text: string): number {
  const dot = text.indexOf(".");
  return dot < 0 ? 0 : text.length - dot - 1;
}

export function isNegativeAmount(value: string): boolean {
  const n = Number(value);
  return Number.isFinite(n) && n < 0;
}

/** Plain text for an amount: money 2 dp, qty without needless decimals, price as quoted (at least 2 dp). */
export function amountText(value: string, kind: AmountKind, opts: { signed?: boolean } = {}): string {
  if (value.trim() === "" || !Number.isFinite(Number(value))) return value;
  let text: string;
  if (kind === "qty") text = formatQty(value);
  else if (kind === "money") text = formatPrice(value, 2);
  else text = formatPrice(value, Math.min(8, Math.max(2, fractionDigits(value))));
  const n = Number(value);
  return opts.signed && n > 0 ? `+${text}` : text;
}

/** A number cell value: minus sign (U+2212) and down colour when negative, + sign when `signed` and positive. */
export function Amount({
  value,
  kind,
  signed,
  colour,
}: {
  value: string;
  kind: AmountKind;
  signed?: boolean;
  /** Colour positives with the up colour too. Only for changes and P&L. */
  colour?: boolean;
}) {
  const text = amountText(value, kind, signed ? { signed } : {});
  const n = Number(value);
  const cls = n < 0 && isNegativeAmount(value) ? "down" : colour && n > 0 ? "up" : undefined;
  return <span className={cls}>{text}</span>;
}
