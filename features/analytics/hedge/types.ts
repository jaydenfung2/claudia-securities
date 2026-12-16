export const HEDGE_KINDS = ["beta_etf", "pair", "put", "collar", "put_spread"] as const;
export type HedgeKind = (typeof HEDGE_KINDS)[number];

export interface HedgeScenario {
  scenarioId: string;
  ticker: string | null;
  name: string;
  kind: HedgeKind;
  hedgeSymbol: string;
  notional: number;
  hedgeRatio: number;
  params: Record<string, unknown>;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}
