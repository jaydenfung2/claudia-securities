export interface DcfAssumptions {
  years: 5 | 10;
  revenueGrowthPct: number;
  ebitMarginPct: number;
  taxRatePct: number;
  daPctOfRev: number;
  capexPctOfRev: number;
  nwcPctOfRevDelta: number;
  waccPct: number;
  terminalGrowthPct: number;
  exitEvEbitdaMultiple: number;
  cash: number;
  totalDebt: number;
  dilutedShares: number;
  baseRevenue: number;
  baseEbitda: number;
  currentPrice?: number | null;
  riskFreePct?: number;
  beta?: number;
  erpPct?: number;
  preTaxCostOfDebtPct?: number;
}

export interface DcfProjectionYear {
  year: number;
  revenue: number;
  ebit: number;
  nopat: number;
  da: number;
  ebitda: number;
  capex: number;
  deltaNwc: number;
  ufcf: number;
  discountFactor: number;
  pvUfcf: number;
}

export interface DcfResult {
  projections: DcfProjectionYear[];
  pvUfcfSum: number;
  terminalValueGordon: number | null;
  pvTerminalGordon: number | null;
  evGordon: number | null;
  equityValueGordon: number | null;
  pricePerShareGordon: number | null;
  upsidePctGordon: number | null;
  terminalValueExit: number;
  pvTerminalExit: number;
  evExit: number;
  equityValueExit: number;
  pricePerShareExit: number | null;
  upsidePctExit: number | null;
  impliedPrice: number | null;
  impliedEv: number | null;
  impliedEquityValue: number | null;
  upsidePct: number | null;
  tvPctOfEvGordon: number | null;
  tvPctOfEvExit: number | null;
  impliedExitMultipleFromGordon: number | null;
  impliedTerminalGrowthFromExit: number | null;
}

export interface SavedDcfModel {
  modelId: string;
  symbol: string;
  name: string;
  assumptions: DcfAssumptions;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

export type SensitivityRowAxis = "wacc" | "revGrowth";
export type SensitivityColAxis = "tg" | "exitMultiple" | "ebitMargin";

export interface SensitivityGrid {
  rowAxis: SensitivityRowAxis;
  colAxis: SensitivityColAxis;
  rowValues: number[];
  colValues: number[];
  cells: (number | null)[][];
  basePrice: number | null;
}

export interface FootballFieldBar {
  id: string;
  label: string;
  low: number;
  mid: number;
  high: number;
  tone: "accent" | "up" | "down" | "muted";
  note?: string;
}

export interface WaccInputs {
  riskFreePct: number;
  beta: number;
  erpPct: number;
  preTaxCostOfDebtPct: number;
  taxRatePct: number;
  marketCap: number;
  totalDebt: number;
}

export interface FootballFieldInputs {
  currentPrice: number | null;
  week52Low: number | null;
  week52High: number | null;
  bear: DcfResult;
  base: DcfResult;
  bull: DcfResult;
  peerImpliedLow?: number | null;
  peerImpliedHigh?: number | null;
  peerLabel?: string;
}
