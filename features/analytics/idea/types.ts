export const IDEA_DIRECTIONS = ["long", "short"] as const;
export type IdeaDirection = (typeof IDEA_DIRECTIONS)[number];

export const IDEA_STAGES = [
  "sourcing",
  "screen",
  "deep_dive",
  "ic_ready",
  "approved",
  "passed",
] as const;
export type IdeaStage = (typeof IDEA_STAGES)[number];

export const ACTIVE_STAGES: readonly IdeaStage[] = [
  "sourcing",
  "screen",
  "deep_dive",
  "ic_ready",
  "approved",
];

export const STAGE_LABELS: Record<IdeaStage, string> = {
  sourcing: "Sourcing",
  screen: "Screen",
  deep_dive: "Deep Dive",
  ic_ready: "IC Ready",
  approved: "Approved",
  passed: "Passed",
};

export interface IdeaItem {
  ideaId: string;
  symbol: string;
  title: string;
  direction: IdeaDirection;
  stage: IdeaStage;
  conviction: number;
  entryPrice: string | null;
  targetPrice: string | null;
  passedPrice: string | null;
  passedAt: string | null;
  ownerInitials: string | null;
  thesisSummary: string;
  archivedAt: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface LiveQuoteSnapshot {
  symbol: string;
  price: number;
  currency: string | null;
  source: string;
  asOf: string;
}

export type ShadowOutcome = "good_pass" | "missed_winner" | "pending";

export interface ShadowRow {
  item: IdeaItem;
  refPrice: number | null;
  refSource: "passed_price" | "entry_price" | null;
  livePrice: number | null;
  liveCurrency: string | null;
  liveSource: string | null;
  stockReturnPct: number | null;
  /** What the idea would have returned (negated for shorts). */
  ideaReturnPct: number | null;
  /** Alpha of the pass decision: positive means passing avoided a loss. */
  passAlphaPct: number | null;
  outcome: ShadowOutcome;
}

export interface ShadowSummary {
  trackedCount: number;
  pricedCount: number;
  goodPassCount: number;
  missedWinnerCount: number;
  hitRatePct: number | null;
  avgIdeaReturnPct: number | null;
  avgPassAlphaPct: number | null;
  bestPass: ShadowRow | null;
  worstMiss: ShadowRow | null;
}
