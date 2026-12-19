export type ErnStance = "bullish" | "neutral" | "bearish" | "watch";

export interface EarningsSurpriseRow {
  fiscalQuarter: string;
  dateReported: string | null;
  epsActual: number | null;
  epsForecast: number | null;
  surprisePct: number | null;
  numEstimates: number | null;
}

export interface EarningsForecastRow {
  fiscalEnd: string;
  consensusEps: number | null;
  highEps: number | null;
  lowEps: number | null;
  numEstimates: number | null;
  numUp: number | null;
  numDown: number | null;
  cadence: "quarterly" | "yearly";
}

export interface EarningsCalendarRow {
  symbol: string;
  name: string;
  time: string;
  marketCap: string | null;
  fiscalQuarterEnding: string | null;
  epsForecast: number | null;
  numEstimates: number | null;
  lastYearEps: number | null;
  lastYearRptDt: string | null;
}

export interface PiotroskiSignal {
  key:
    | "roaPositive"
    | "cfoPositive"
    | "dRoaPositive"
    | "accruals"
    | "dLeverageNegative"
    | "dCurrentRatioPositive"
    | "noDilution"
    | "dGrossMarginPositive"
    | "dAssetTurnoverPositive";
  label: string;
  passed: boolean | null;
  detail: string;
}

export interface PiotroskiBreakdown {
  total: number;
  maxAvailable: number;
  roaPositive: boolean | null;
  cfoPositive: boolean | null;
  dRoaPositive: boolean | null;
  accruals: boolean | null;
  dLeverageNegative: boolean | null;
  dCurrentRatioPositive: boolean | null;
  noDilution: boolean | null;
  dGrossMarginPositive: boolean | null;
  dAssetTurnoverPositive: boolean | null;
  signals: PiotroskiSignal[];
}

export interface BeneishResult {
  mScore: number;
  flag: "low_risk" | "elevated";
}

export interface QualityScorecard {
  periodLabel: string | null;
  prevPeriodLabel: string | null;
  piotroski: PiotroskiBreakdown;
  altmanZ: number | null;
  altmanZone: "safe" | "grey" | "distress" | null;
  altmanIsProxy: boolean;
  beneish: BeneishResult | null;
  sloanAccrual: number | null;
  fcfToNetIncome: number | null;
  netShareDilutionPct: number | null;
}

export interface ErnNote {
  noteId: string;
  symbol: string;
  fiscalPeriod: string;
  stance: ErnStance;
  note: string;
  createdBy: string;
  createdAt: string;
  version: number;
}
