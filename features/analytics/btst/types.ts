export const BACKTEST_MODES = [
  "static_weights",
  "equal_weight",
  "inverse_vol",
  "momentum_top_n",
  "low_beta",
  "ma_trend_filter",
] as const;
export type BacktestMode = (typeof BACKTEST_MODES)[number];

export const REBAL_FREQS = ["monthly", "quarterly", "annual", "none"] as const;
export type RebalFreq = (typeof REBAL_FREQS)[number];

export interface PricePoint {
  date: string;
  close: number;
}

export interface BacktestConfig {
  symbols: string[];
  benchmark: string;
  mode: BacktestMode;
  freq: RebalFreq;
  commissionBps: number;
  slippageBps: number;
  weights?: Record<string, number>;
  lookbackDays?: number;
  volWindow?: number;
  maWindow?: number;
  topN?: number;
  riskFreeRatePct?: number;
  startDate?: string;
  endDate?: string;
}

export interface CurvePoint {
  date: string;
  value: number;
}

export interface MonthlyReturnRow {
  year: number;
  /** 12 elements, Jan (0) to Dec (11), percentage points or null when unobserved. */
  months: (number | null)[];
  ytd: number | null;
}

export interface BacktestStats {
  startDate: string;
  endDate: string;
  numDays: number;
  totalReturnPct: number;
  cagrPct: number;
  annualizedVolPct: number;
  sharpe: number;
  sortino: number;
  calmar: number;
  maxDrawdownPct: number;
  annualizedTurnoverPct: number;
  winRatePct: number;
}

export interface BacktestResult {
  equityCurve: CurvePoint[];
  benchmarkCurve: CurvePoint[];
  drawdownCurve: CurvePoint[];
  monthlyReturns: MonthlyReturnRow[];
  stats: BacktestStats;
  benchmarkStats: BacktestStats;
  inSample: BacktestStats;
  outOfSample: BacktestStats;
  rebalanceCount: number;
  finalWeights: Record<string, number>;
  symbolsUsed: string[];
}

export interface SavedStrategy {
  strategyId: string;
  name: string;
  config: BacktestConfig;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

export const MODE_LABELS: Record<BacktestMode, string> = {
  static_weights: "Static Weights",
  equal_weight: "Equal Weight",
  inverse_vol: "Inverse Volatility",
  momentum_top_n: "Momentum Top-N",
  low_beta: "Low Beta",
  ma_trend_filter: "MA Trend Filter",
};

export const FREQ_LABELS: Record<RebalFreq, string> = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  annual: "Annual",
  none: "None (Buy & Hold)",
};

export const DEFAULT_CONFIG: BacktestConfig = {
  symbols: ["SPY", "QQQ", "IWM", "TLT", "GLD"],
  benchmark: "SPY",
  mode: "equal_weight",
  freq: "monthly",
  commissionBps: 5,
  slippageBps: 5,
  lookbackDays: 126,
  volWindow: 60,
  maWindow: 200,
  topN: 3,
  riskFreeRatePct: 0,
};

export function isBacktestMode(v: string | undefined): v is BacktestMode {
  return v !== undefined && (BACKTEST_MODES as readonly string[]).includes(v);
}

export function isRebalFreq(v: string | undefined): v is RebalFreq {
  return v !== undefined && (REBAL_FREQS as readonly string[]).includes(v);
}
