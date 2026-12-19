import { add, formatDecimal, neg, parseDecimal, sign, sub, ZERO, type Decimal } from "@shared/decimal";
import type { TradeSide } from "@shared/api";

/** Signed effect of a trade on a position: buy and cover add, sell and short subtract. */
export function signedQty(side: TradeSide, quantity: string): Decimal {
  const q = parseDecimal(quantity);
  return side === "buy" || side === "cover" ? q : neg(q);
}

/**
 * Warning to show before booking, or null. Asks when the trade takes a long position through zero
 * to short (or a short through zero to long), and when a plain "sell" is booked with nothing to sell.
 * `current` is the position now; `replacing` is the signed effect of a trade being amended.
 */
export function crossingWarning(
  current: string,
  side: TradeSide,
  quantity: string,
  replacing: Decimal = ZERO,
): string | null {
  const base = sub(parseDecimal(current), replacing);
  const after = add(base, signedQty(side, quantity));
  const was = sign(base);
  const now = sign(after);
  if (was > 0 && now < 0) return `This will go short ${formatDecimal(neg(after))}.`;
  if (was < 0 && now > 0) return `This will go long ${formatDecimal(after)}.`;
  if (was === 0 && now < 0 && side === "sell") return `Nothing is held, so this will go short ${formatDecimal(neg(after))}.`;
  return null;
}

export interface PreTradeImpact {
  newQty: number;
  tradeNotional: number;
  postWeightPct: number | null;
  limitBreaches: string[];
}

export interface RiskLimitLite {
  name: string;
  metric: string;
  threshold: number;
  severity: "warn" | "breach";
  active: boolean | number;
}

/** Computes post-trade quantity, notional, portfolio weight % and max_weight_pct limit checks. */
export function computePreTradeImpact(
  currentQty: number,
  side: TradeSide,
  quantity: number,
  price: number,
  portfolioGrossValue: number,
  limits: readonly RiskLimitLite[] = [],
): PreTradeImpact | null {
  if (!(quantity > 0) || !Number.isFinite(price) || price < 0) return null;
  const delta = side === "buy" || side === "cover" ? quantity : -quantity;
  const newQty = currentQty + delta;
  const tradeNotional = quantity * price;
  const oldPosVal = Math.abs(currentQty * price);
  const newPosVal = Math.abs(newQty * price);
  const denom = Math.max(portfolioGrossValue - oldPosVal + newPosVal, newPosVal);
  const postWeightPct = denom > 0 ? (newPosVal / denom) * 100 : null;
  const limitBreaches: string[] = [];
  if (postWeightPct !== null) {
    for (const l of limits) {
      if (!l.active || l.metric !== "max_weight_pct") continue;
      if (postWeightPct > l.threshold) {
        limitBreaches.push(`${l.severity.toUpperCase()} ${l.name}: ${postWeightPct.toFixed(1)}% > ${l.threshold.toFixed(1)}%`);
      }
    }
  }
  return { newQty, tradeNotional, postWeightPct, limitBreaches };
}
