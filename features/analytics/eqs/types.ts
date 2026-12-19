export const SCREEN_FIELD_KEYS = [
  "pe",
  "evSales",
  "evEbit",
  "pb",
  "fcfYield",
  "grossMargin",
  "opMargin",
  "fcfMargin",
  "roe",
  "netDebtToEbit",
  "revGrowth",
  "epsGrowth",
  "return1m",
  "return3m",
  "return6m",
  "return1y",
  "pctFrom52wHigh",
  "rsi14",
  "marketCap",
  "volatility",
] as const;

export type ScreenField = (typeof SCREEN_FIELD_KEYS)[number];

export const SCREEN_OPS = ["gt", "gte", "lt", "lte", "between"] as const;

export type ScreenOp = (typeof SCREEN_OPS)[number];

export interface ScreenRule {
  id?: string;
  field: ScreenField;
  op: ScreenOp;
  value: number;
  valueTo?: number | null;
}

export interface FactorWeights {
  value: number;
  quality: number;
  growth: number;
  momentum: number;
  lowVol: number;
}

export interface EquityFactorRow {
  symbol: string;
  name: string;
  exchange: string | null;
  listingId: string | null;
  securityId: string | null;
  currency: string | null;
  source: "securities" | "preset" | "custom";
  price: number | null;
  marketCap: number | null;
  ev: number | null;
  pe: number | null;
  evSales: number | null;
  evEbit: number | null;
  pb: number | null;
  fcfYield: number | null;
  grossMargin: number | null;
  opMargin: number | null;
  fcfMargin: number | null;
  roe: number | null;
  netDebtToEbit: number | null;
  revGrowth: number | null;
  epsGrowth: number | null;
  return1m: number | null;
  return3m: number | null;
  return6m: number | null;
  return1y: number | null;
  pctFrom52wHigh: number | null;
  rsi14: number | null;
  volatility: number | null;
}

export interface RankedEquityRow extends EquityFactorRow {
  rank: number;
  compositeScore: number | null;
  compositePercentile: number | null;
  valueScore: number | null;
  qualityScore: number | null;
  growthScore: number | null;
  momentumScore: number | null;
  lowVolScore: number | null;
  valuePct: number | null;
  qualityPct: number | null;
  growthPct: number | null;
  momentumPct: number | null;
  lowVolPct: number | null;
}

export interface SavedScreen {
  screenId: string;
  name: string;
  rules: ScreenRule[];
  weights: FactorWeights | null;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}
