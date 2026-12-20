/**
 * Positions derived from trades (doc 03: trades are the source of truth).
 *
 * Pure: no database, no clock. `core/positionsDb.ts` reads trades and stores
 * the result.
 *
 * Rules
 * - Only `booked` trades count. `cancelled` trades are ignored. An `amended`
 *   trade is history: it is superseded by the booked trade whose `supersedes`
 *   points at it. Any trade that a booked trade supersedes is excluded, whatever
 *   its own status. Only booked superseders count, so a cancelled amendment
 *   hides nothing.
 * - Order: trade_date, then created_at, then trade_id.
 * - Average-cost method. Signed quantity: buy and cover add, sell and short subtract.
 *   Adding in the direction of the position (or opening from flat) moves the
 *   average cost to the quantity-weighted average of old cost and trade price.
 *   Trading against the position closes `min(|trade|, |position|)` at the average
 *   cost and realises (price - avg) * qty for a long, (avg - price) * qty for a short.
 *   The average cost of what remains does not change. Any excess opens a new
 *   position in the other direction at the trade price (flip through zero).
 * - FEES: every fee is expensed immediately into realised P&L on the trade that
 *   incurred it (opening or closing). They are NOT added to avg_cost, so
 *   avg_cost is always a pure price average and a position's realised P&L can be
 *   negative before anything is closed. A flip trade pays its whole fee once.
 * - A position that returns to zero is kept with quantity "0", avg_cost "0" and
 *   its realised P&L. Amounts are in the security's own currency.
 * - Exact decimals only (shared/decimal). Internally the open cost is kept as a
 *   total (qty x price, exact) and divided only when closing, with 12 decimal
 *   places. Output avg_cost and realised_pnl are rounded to 8 decimal places and
 *   written without trailing zeros; quantity is exact.
 */
import {
  abs,
  add,
  cmp,
  div,
  formatDecimal,
  isZero,
  mul,
  neg,
  parseDecimal,
  round,
  sign,
  sub,
  ZERO,
  type Decimal,
} from "@shared/decimal";

export type Side = "buy" | "sell" | "short" | "cover";
export type TradeStatus = "proposed" | "booked" | "rejected" | "cancelled" | "amended";

export interface TradeInput {
  tradeId: string;
  securityId: string;
  side: Side;
  /** Positive decimal text. */
  quantity: string;
  /** Non-negative decimal text. */
  price: string;
  /** Non-negative decimal text. Empty or null counts as 0. */
  fees?: string | null;
  tradeDate: string;
  status: TradeStatus;
  supersedes?: string | null;
  createdAt?: string | null;
}

export interface DerivedPosition {
  securityId: string;
  /** Signed: negative is short. "0" when closed. */
  quantity: string;
  avgCost: string;
  realisedPnl: string;
}

const INTERNAL_DP = 12;
const OUTPUT_DP = 8;

/** The trades that count: booked, and not superseded by another booked trade. */
export function effectiveTrades<T extends TradeInput>(trades: readonly T[]): T[] {
  const superseded = new Set<string>();
  for (const t of trades) {
    if (t.status === "booked" && t.supersedes) superseded.add(t.supersedes);
  }
  return trades.filter((t) => t.status === "booked" && !superseded.has(t.tradeId));
}

function compareTrades(a: TradeInput, b: TradeInput): number {
  return (
    a.tradeDate.localeCompare(b.tradeDate) ||
    (a.createdAt ?? "").localeCompare(b.createdAt ?? "") ||
    a.tradeId.localeCompare(b.tradeId)
  );
}

interface State {
  /** Signed quantity. */
  qty: Decimal;
  /** Total cost (or proceeds, for a short) of the open quantity: |qty| x avg. */
  cost: Decimal;
  realised: Decimal;
}

function parsePositive(label: string, tradeId: string, text: string): Decimal {
  const d = parseDecimal(text);
  if (sign(d) < 0) throw new RangeError(`Trade ${tradeId}: ${label} must not be negative`);
  return d;
}

function apply(state: State, t: TradeInput): State {
  const qty = parsePositive("quantity", t.tradeId, t.quantity);
  if (isZero(qty)) throw new RangeError(`Trade ${t.tradeId}: quantity must be above zero`);
  const price = parsePositive("price", t.tradeId, t.price);
  const fees = t.fees ? parsePositive("fees", t.tradeId, t.fees) : ZERO;

  const delta = t.side === "buy" || t.side === "cover" ? qty : neg(qty);
  let realised = sub(state.realised, fees);
  const open = sign(state.qty);

  // Opening, or adding in the same direction.
  if (open === 0 || open === sign(delta)) {
    return {
      qty: add(state.qty, delta),
      cost: add(state.cost, mul(qty, price)),
      realised,
    };
  }

  // Trading against the position: close first, then maybe flip.
  const held = abs(state.qty);
  const closing = cmp(qty, held) < 0 ? qty : held;
  const closedCost = cmp(closing, held) === 0 ? state.cost : div(mul(state.cost, closing), held, INTERNAL_DP);
  const closedValue = mul(closing, price);
  // Long: sold at price, paid avg. Short: sold at avg, bought back at price.
  realised = add(realised, open > 0 ? sub(closedValue, closedCost) : sub(closedCost, closedValue));

  const remainingCost = sub(state.cost, closedCost);
  const excess = sub(qty, closing);
  if (isZero(excess)) {
    const newQty = add(state.qty, delta);
    return { qty: newQty, cost: isZero(newQty) ? ZERO : remainingCost, realised };
  }
  // Flipped through zero: the excess opens the other direction at the trade price.
  return { qty: delta.units < 0n ? neg(excess) : excess, cost: mul(excess, price), realised };
}

/**
 * Positions for a set of trades (normally one portfolio). Result is sorted by
 * security id. Throws RangeError on unparseable or invalid amounts.
 */
export function derivePositions(trades: readonly TradeInput[]): DerivedPosition[] {
  const states = new Map<string, State>();
  const ordered = effectiveTrades(trades).sort(compareTrades);
  for (const t of ordered) {
    const prev = states.get(t.securityId) ?? { qty: ZERO, cost: ZERO, realised: ZERO };
    states.set(t.securityId, apply(prev, t));
  }
  return [...states.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([securityId, s]) => ({
      securityId,
      quantity: formatDecimal(s.qty),
      avgCost: isZero(s.qty) ? "0" : formatDecimal(round(div(s.cost, abs(s.qty), INTERNAL_DP), OUTPUT_DP)),
      realisedPnl: formatDecimal(round(s.realised, OUTPUT_DP)),
    }));
}
