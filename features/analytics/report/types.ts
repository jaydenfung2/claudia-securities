export const REPORT_PERIODS = ["1W", "MTD", "QTD", "YTD", "ALL", "CUSTOM"] as const;
export const TEARSHEET_PERIODS = ["MTD", "QTD", "YTD", "ALL"] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

export const REPORT_PERIOD_LABELS: Record<ReportPeriod, string> = {
  "1W": "This Week (1W)",
  MTD: "MTD",
  QTD: "QTD",
  YTD: "YTD",
  ALL: "ALL",
  CUSTOM: "Custom",
};

export interface CurvePoint {
  date: string; // YYYY-MM-DD
  nav: number;
  benchmark?: number | null;
}

export interface MonthlyReturnYear {
  year: number;
  /** 12 slots: Jan (0) through Dec (11), percentage points (e.g. 2.5 = +2.50%). */
  months: (number | null)[];
  ytdPct: number | null;
}

export interface HoldingSummary {
  symbol: string;
  name: string;
  currency: string;
  sector: string;
  side: "LONG" | "SHORT";
  quantity: number;
  marketValueGbp: number;
  weightNavPct: number;
  unrealisedPnlPct: number;
}

export interface ExposureBucket {
  label: string;
  valueGbp: number;
  weightNavPct: number;
}

export interface CommentaryNote {
  noteId: string;
  title: string;
  body: string;
  updatedAt: string;
  author: string;
}

export interface TearsheetIndustryBeta {
  etf: string;
  sector: string;
  beta: number;
}

export interface TearsheetFactors {
  marketProxy: string;
  marketBeta: number;
  industryBetas: TearsheetIndustryBeta[];
  ratesBeta: number | null;
  r2: number;
  systematicPct: number;
  idioPct: number;
}

export interface HoldingPeriodMove {
  symbol: string;
  name: string;
  currency: string;
  side: "LONG" | "SHORT";
  weightNavPct: number;
  startPrice: number;
  endPrice: number;
  periodMovePct: number | null;
  localPnlGbp: number;
  fxPnlGbp: number;
  periodPnlGbp: number;
  contribBps: number | null;
}

export interface TearsheetMetrics {
  navGbp: number;
  startingCapitalGbp: number;
  periodReturnPct: number | null;
  benchmarkReturnPct: number | null;
  activeReturnPct: number | null;
  annualisedVolPct: number | null;
  sharpe: number | null;
  alphaAnnPct: number | null;
  maxDrawdownPct: number | null;
  var10d95Pct: number | null;
  var10d99Pct: number | null;
  positiveMonthsPct: number | null;
  longExposureGbp: number;
  longExposurePct: number;
  shortExposureGbp: number;
  shortExposurePct: number;
  grossExposureGbp: number;
  grossExposurePct: number;
  netExposureGbp: number;
  netExposurePct: number;
  cashGbp: number;
  cashPct: number;
}

export interface WeeklyTradeRow {
  tradeId: string;
  tradeDate: string;
  side: string;
  symbol: string;
  exchange: string;
  currency: string;
  quantity: number;
  priceLocal: number;
  fxToGbp: number;
  notionalGbp: number;
  feesGbp: number;
  note: string | null;
}

export interface WeeklyActivitySummary {
  tradeCount: number;
  buyNotionalGbp: number;
  sellNotionalGbp: number;
  shortNotionalGbp: number;
  coverNotionalGbp: number;
  totalNotionalGbp: number;
  totalFeesGbp: number;
  turnoverPctNav: number;
}

export interface WeeklyPnlSummary {
  totalPnlGbp: number;
  localPnlGbp: number;
  fxPnlGbp: number;
  crossPnlGbp: number;
  longPnlGbp: number;
  shortPnlGbp: number;
  marketPnlGbp: number | null;
  industryPnlGbp: number | null;
  macroPnlGbp: number | null;
  alphaPnlGbp: number | null;
}

export interface WeeklyInvestorReportData {
  fundName: string;
  strategy: string | null;
  baseCurrency: string;
  benchmarkSymbol: string;
  fromDate: string;
  toDate: string;
  generatedAtIso: string;
  navGbp: number;
  overallReturnPct: number | null;
  weeklyReturnPct: number | null;
  benchmarkReturnPct: number | null;
  activeReturnPct: number | null;
  currentSharpe: number | null;
  currentAlphaAnnPct: number | null;
  currentDrawdownPct: number | null;
  annualVolPct: number | null;
  grossExposurePct: number;
  netExposurePct: number;
  cashPct: number;
  pnl: WeeklyPnlSummary;
  activity: WeeklyActivitySummary;
  trades: WeeklyTradeRow[];
  movers: HoldingPeriodMove[];
  topLongs: HoldingSummary[];
  topShorts: HoldingSummary[];
  sectorExposure: ExposureBucket[];
  currencyExposure: ExposureBucket[];
  factors: TearsheetFactors | null;
  curve: CurvePoint[];
  historicalCurve: CurvePoint[];
  commentaryText: string;
}

export interface TearsheetData {
  fundName: string;
  strategy: string | null;
  baseCurrency: string;
  benchmarkSymbol: string;
  period: ReportPeriod;
  periodStart: string | null;
  periodEnd: string | null;
  generatedAtIso: string;
  metrics: TearsheetMetrics;
  curve: CurvePoint[];
  monthlyReturns: MonthlyReturnYear[];
  topLongs: HoldingSummary[];
  topShorts: HoldingSummary[];
  holdingMoves: HoldingPeriodMove[];
  factors: TearsheetFactors | null;
  currencyExposure: ExposureBucket[];
  sectorExposure: ExposureBucket[];
  commentary: CommentaryNote | null;
}
