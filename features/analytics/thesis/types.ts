export const STANCES = ["long", "short", "watch", "pass"] as const;
export type Stance = (typeof STANCES)[number];

export const CONVICTIONS = [1, 2, 3, 4, 5] as const;
export type Conviction = (typeof CONVICTIONS)[number];

export const CATALYST_IMPACTS = ["high", "medium", "low"] as const;
export type CatalystImpact = (typeof CATALYST_IMPACTS)[number];

export const CATALYST_STATUSES = ["upcoming", "hit", "missed", "cancelled"] as const;
export type CatalystStatus = (typeof CATALYST_STATUSES)[number];

export interface ThesisSnapshot {
  price: number | null;
  currency?: string | null;
  capturedAt: string;
}

export interface ThesisMemo {
  memoId: string;
  symbol: string;
  stance: Stance;
  conviction: Conviction;
  targetPrice: number | null;
  bullCase: string;
  baseCase: string;
  bearCase: string;
  variantPerception: string;
  keyRisks: string;
  killCriteria: string;
  snapshot: ThesisSnapshot | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

export interface ThesisCatalyst {
  catalystId: string;
  symbol: string;
  title: string;
  expectedDate: string;
  impact: CatalystImpact;
  status: CatalystStatus;
  linkedRef: string | null;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}
