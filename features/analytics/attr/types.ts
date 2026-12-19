export interface BenchmarkComponent {
  symbol: string;
  weight: number;
}

export interface AttrBenchmark {
  benchId: string;
  name: string;
  components: BenchmarkComponent[];
  sectorMap: Record<string, string>;
  createdBy: string;
  createdAt: string;
  version: number;
}

export interface CurvePoint {
  date: string;
  value: number;
}

export interface PerfSummary {
  startDate: string | null;
  endDate: string | null;
  observations: number;
  totalReturnPct: number;
  annualizedReturnPct: number | null;
  annualizedVolPct: number | null;
  sharpe: number | null;
  sortino: number | null;
  maxDrawdownPct: number;
  winRatePct: number | null;
  profitFactor: number | null;
}

export interface MonthlyReturnRow {
  year: number;
  /** 12 entries (Jan=0 .. Dec=11), values in percent (e.g. 2.5 for +2.5%). */
  months: (number | null)[];
  ytdPct: number | null;
}

export interface BrinsonInput {
  group: string;
  wp: number;
  wb: number;
  rp: number;
  rb: number;
}

export interface BrinsonRow extends BrinsonInput {
  activeWeight: number;
  allocation: number;
  selection: number;
  interaction: number;
  totalEffect: number;
}

export interface BrinsonResult {
  rows: BrinsonRow[];
  totalPortfolioWeight: number;
  totalBenchmarkWeight: number;
  totalPortfolioReturn: number;
  totalBenchmarkReturn: number;
  activeReturn: number;
  totalAllocation: number;
  totalSelection: number;
  totalInteraction: number;
  totalEffect: number;
}

export interface ExposurePoint {
  date: string;
  gross: number;
  net: number;
  long: number;
  short: number;
  nav: number;
}

export interface RollingMetricPoint {
  date: string;
  volPct: number;
  sharpe: number;
}
