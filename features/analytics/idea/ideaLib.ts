import {
  ACTIVE_STAGES,
  IDEA_STAGES,
  type IdeaDirection,
  type IdeaItem,
  type IdeaStage,
  type LiveQuoteSnapshot,
  type ShadowOutcome,
  type ShadowRow,
  type ShadowSummary,
} from "./types";

const DECIMAL_RE = /^\d+(?:\.\d{1,8})?$/;

export function normalizeSymbol(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, "").slice(0, 24);
}

/** Parses a positive finite decimal price string, returning canonical trimmed string or null. */
export function parsePositivePrice(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!DECIMAL_RE.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0) return null;
  return trimmed;
}

export function nextActiveStage(stage: IdeaStage): IdeaStage | null {
  const idx = ACTIVE_STAGES.indexOf(stage);
  if (idx < 0 || idx >= ACTIVE_STAGES.length - 1) return null;
  return ACTIVE_STAGES[idx + 1] ?? null;
}

export function prevActiveStage(stage: IdeaStage): IdeaStage | null {
  const idx = ACTIVE_STAGES.indexOf(stage);
  if (idx <= 0) return null;
  return ACTIVE_STAGES[idx - 1] ?? null;
}

export function computeUpsidePct(
  direction: IdeaDirection,
  entryPrice: string | number | null | undefined,
  targetPrice: string | number | null | undefined,
): number | null {
  const entry = entryPrice === null || entryPrice === undefined ? NaN : Number(entryPrice);
  const target = targetPrice === null || targetPrice === undefined ? NaN : Number(targetPrice);
  if (!Number.isFinite(entry) || !Number.isFinite(target) || entry <= 0) return null;
  const rawMove = ((target - entry) / entry) * 100;
  return direction === "short" ? -rawMove : rawMove;
}

export function groupItemsByStage(items: readonly IdeaItem[]): Record<IdeaStage, IdeaItem[]> {
  const out: Record<IdeaStage, IdeaItem[]> = {
    sourcing: [],
    screen: [],
    deep_dive: [],
    ic_ready: [],
    approved: [],
    passed: [],
  };
  for (const item of items) {
    out[item.stage].push(item);
  }
  return out;
}

export function countByStage(items: readonly IdeaItem[]): Record<IdeaStage, number> {
  const counts: Record<IdeaStage, number> = {
    sourcing: 0,
    screen: 0,
    deep_dive: 0,
    ic_ready: 0,
    approved: 0,
    passed: 0,
  };
  for (const s of IDEA_STAGES) counts[s] = 0;
  for (const item of items) counts[item.stage] += 1;
  return counts;
}

export function computeShadowReturn(
  direction: IdeaDirection,
  refPrice: number | null,
  livePrice: number | null,
): {
  stockReturnPct: number | null;
  ideaReturnPct: number | null;
  passAlphaPct: number | null;
  outcome: ShadowOutcome;
} {
  if (
    refPrice === null ||
    livePrice === null ||
    !Number.isFinite(refPrice) ||
    !Number.isFinite(livePrice) ||
    refPrice <= 0 ||
    livePrice <= 0
  ) {
    return {
      stockReturnPct: null,
      ideaReturnPct: null,
      passAlphaPct: null,
      outcome: "pending",
    };
  }
  const stockReturnPct = ((livePrice - refPrice) / refPrice) * 100;
  const ideaReturnPct = direction === "short" ? -stockReturnPct : stockReturnPct;
  const passAlphaPct = -ideaReturnPct;
  const outcome: ShadowOutcome = ideaReturnPct <= 0 ? "good_pass" : "missed_winner";
  return { stockReturnPct, ideaReturnPct, passAlphaPct, outcome };
}

export function buildShadowRows(
  items: readonly IdeaItem[],
  quotesBySymbol: Record<string, LiveQuoteSnapshot | undefined>,
): ShadowRow[] {
  return items.map((item) => {
    const passedNum = item.passedPrice ? Number(item.passedPrice) : NaN;
    const entryNum = item.entryPrice ? Number(item.entryPrice) : NaN;
    let refPrice: number | null = null;
    let refSource: ShadowRow["refSource"] = null;
    if (Number.isFinite(passedNum) && passedNum > 0) {
      refPrice = passedNum;
      refSource = "passed_price";
    } else if (Number.isFinite(entryNum) && entryNum > 0) {
      refPrice = entryNum;
      refSource = "entry_price";
    }
    const quote = quotesBySymbol[normalizeSymbol(item.symbol)];
    const livePrice = quote && Number.isFinite(quote.price) && quote.price > 0 ? quote.price : null;
    const metrics = computeShadowReturn(item.direction, refPrice, livePrice);
    return {
      item,
      refPrice,
      refSource,
      livePrice,
      liveCurrency: quote?.currency ?? null,
      liveSource: quote?.source ?? null,
      stockReturnPct: metrics.stockReturnPct,
      ideaReturnPct: metrics.ideaReturnPct,
      passAlphaPct: metrics.passAlphaPct,
      outcome: metrics.outcome,
    };
  });
}

export function summarizeShadow(rows: readonly ShadowRow[]): ShadowSummary {
  const priced = rows.filter(
    (r) => r.passAlphaPct !== null && r.ideaReturnPct !== null && r.outcome !== "pending",
  );
  const goodPassCount = priced.filter((r) => r.outcome === "good_pass").length;
  const missedWinnerCount = priced.filter((r) => r.outcome === "missed_winner").length;
  const pricedCount = priced.length;

  const avgIdeaReturnPct =
    pricedCount > 0 ? priced.reduce((acc, r) => acc + (r.ideaReturnPct ?? 0), 0) / pricedCount : null;
  const avgPassAlphaPct =
    pricedCount > 0 ? priced.reduce((acc, r) => acc + (r.passAlphaPct ?? 0), 0) / pricedCount : null;

  let bestPass: ShadowRow | null = null;
  let worstMiss: ShadowRow | null = null;
  for (const row of priced) {
    const alpha = row.passAlphaPct ?? 0;
    if (!bestPass || alpha > (bestPass.passAlphaPct ?? -Infinity)) bestPass = row;
    if (!worstMiss || alpha < (worstMiss.passAlphaPct ?? Infinity)) worstMiss = row;
  }

  return {
    trackedCount: rows.length,
    pricedCount,
    goodPassCount,
    missedWinnerCount,
    hitRatePct: pricedCount > 0 ? (goodPassCount / pricedCount) * 100 : null,
    avgIdeaReturnPct,
    avgPassAlphaPct,
    bestPass,
    worstMiss,
  };
}
