export const REPORT_PERIODS = ["MTD", "QTD", "YTD", "ALL"] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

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

export interface TearsheetMetrics {
  navGbp: number;
  startingCapitalGbp: number;
  periodReturnPct: number | null;
  benchmarkReturnPct: number | null;
  activeReturnPct: number | null;
  annualisedVolPct: number | null;
  sharpe: number | null;
  maxDrawdownPct: number | null;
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
  currencyExposure: ExposureBucket[];
  sectorExposure: ExposureBucket[];
  commentary: CommentaryNote | null;
}
