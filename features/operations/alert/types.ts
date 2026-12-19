export const ALERT_KINDS = [
  "price_above",
  "price_below",
  "pct_move_abs",
  "high_52w",
  "low_52w",
  "weight_above",
  "drawdown_below",
  "new_filing",
] as const;

export type AlertKind = (typeof ALERT_KINDS)[number];

export interface AlertRule {
  ruleId: string;
  symbol: string | null;
  kind: AlertKind;
  threshold: number;
  cooldownMins: number;
  active: boolean;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

export interface AlertEvent {
  eventId: string;
  ruleId: string | null;
  symbol: string | null;
  message: string;
  triggeredValue: number | null;
  triggeredAt: string;
  acked: boolean;
  ackedBy: string | null;
  ackedAt: string | null;
}

export interface EvalSnapshot {
  symbol?: string | null;
  price?: number | null;
  previousClose?: number | null;
  week52High?: number | null;
  week52Low?: number | null;
  weightPct?: number | null;
  drawdownPct?: number | null;
  newFilingCount?: number | null;
}
