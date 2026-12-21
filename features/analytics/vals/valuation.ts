import type { ThesisMemo } from "../thesis/types";
import { upsideToTargetPct } from "../thesis/thesisMath";
import type { LiveQuoteInfo } from "../thesis/useLivePrice";

export function memoGroups(memos: readonly ThesisMemo[]) {
  const groups = new Map<string, ThesisMemo[]>();
  for (const memo of [...memos].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const group = groups.get(memo.symbol);
    if (group) group.push(memo);
    else groups.set(memo.symbol, [memo]);
  }
  return groups;
}

export function valuation(memo: ThesisMemo, quote?: LiveQuoteInfo) {
  const currency = memo.snapshot?.currency;
  const price = quote?.price ?? null;
  const comparable = currency && currency === quote?.currency && price !== null && price > 0;
  return {
    memo,
    quote,
    gap: comparable ? upsideToTargetPct(price, memo.targetPrice) : null,
    move: comparable ? upsideToTargetPct(memo.snapshot?.price ?? null, price) : null,
  };
}

export function displayPrice(value?: number | null, currency?: string | null) {
  return value == null || !Number.isFinite(value) ? "—" : `${currency || "?"} ${value.toFixed(2)}`;
}
