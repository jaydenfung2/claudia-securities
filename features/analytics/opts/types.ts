export interface OptionLeg {
  side: "buy" | "sell";
  kind: "call" | "put";
  strike: number;
  qty: number;
  premium: number;
  iv: number;
}

export interface OptsStrategy {
  strategyId: string;
  ticker: string;
  name: string;
  spot: number;
  expiry: string | null;
  legs: OptionLeg[];
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}
