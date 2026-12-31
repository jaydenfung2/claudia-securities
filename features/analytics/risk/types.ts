export type RiskLimitMetric =
  | "max_weight_pct"
  | "var_95_pct"
  | "max_drawdown_pct"
  | "gross_exposure_pct"
  | "days_to_liquidate"
  | "actual_drawdown_pct"
  | "actual_max_drawdown_pct"
  | "actual_vol_pct"
  | "min_sharpe"
  | "min_alpha_pct"
  | "net_exposure_abs_pct"
  | "short_exposure_pct"
  | "top5_concentration_pct"
  | "min_cash_pct"
  | "market_beta_abs";

export type RiskLimitCategory = "Actual Performance" | "Portfolio Structure" | "Historical / Liquidity";
export type RiskLimitScope = "actual" | "testing";
export type RiskLimitDirection = "max" | "min";

export interface RiskLimitMetricMeta {
  label: string;
  shortLabel: string;
  category: RiskLimitCategory;
  scope: RiskLimitScope;
  direction: RiskLimitDirection;
  unit: "%" | "d" | "" | "x";
  defaultThreshold: number;
  allowNegative?: boolean;
  allowZero?: boolean;
}

export const RISK_LIMIT_METRICS: Readonly<Record<RiskLimitMetric, RiskLimitMetricMeta>> = {
  // Actual realised performance limits
  actual_drawdown_pct: { label: "Actual current drawdown %", shortLabel: "Current DD", category: "Actual Performance", scope: "actual", direction: "max", unit: "%", defaultThreshold: 10 },
  actual_max_drawdown_pct: { label: "Actual peak-to-trough max DD %", shortLabel: "Actual Max DD", category: "Actual Performance", scope: "actual", direction: "max", unit: "%", defaultThreshold: 15 },
  actual_vol_pct: { label: "Actual realised ann. vol %", shortLabel: "Actual Vol", category: "Actual Performance", scope: "actual", direction: "max", unit: "%", defaultThreshold: 20 },
  min_sharpe: { label: "Min current Sharpe ratio", shortLabel: "Min Sharpe", category: "Actual Performance", scope: "actual", direction: "min", unit: "", defaultThreshold: 0.5, allowNegative: true, allowZero: true },
  min_alpha_pct: { label: "Min current ann. alpha %", shortLabel: "Min Alpha", category: "Actual Performance", scope: "actual", direction: "min", unit: "%", defaultThreshold: 0, allowNegative: true, allowZero: true },
  // Portfolio structure & factor limits
  max_weight_pct: { label: "Max single-name weight %", shortLabel: "Max Weight", category: "Portfolio Structure", scope: "actual", direction: "max", unit: "%", defaultThreshold: 20 },
  gross_exposure_pct: { label: "Gross exposure %", shortLabel: "Gross Exp", category: "Portfolio Structure", scope: "actual", direction: "max", unit: "%", defaultThreshold: 150 },
  net_exposure_abs_pct: { label: "Abs net exposure %", shortLabel: "|Net| Exp", category: "Portfolio Structure", scope: "actual", direction: "max", unit: "%", defaultThreshold: 100 },
  short_exposure_pct: { label: "Short exposure %", shortLabel: "Short Exp", category: "Portfolio Structure", scope: "actual", direction: "max", unit: "%", defaultThreshold: 50 },
  top5_concentration_pct: { label: "Top-5 concentration %", shortLabel: "Top 5 Conc", category: "Portfolio Structure", scope: "actual", direction: "max", unit: "%", defaultThreshold: 60 },
  min_cash_pct: { label: "Min free cash buffer %", shortLabel: "Min Cash", category: "Portfolio Structure", scope: "actual", direction: "min", unit: "%", defaultThreshold: 5, allowZero: true },
  market_beta_abs: { label: "Abs market beta", shortLabel: "|Beta|", category: "Portfolio Structure", scope: "actual", direction: "max", unit: "x", defaultThreshold: 1.3 },
  // Historical simulation & liquidity limits (testing)
  var_95_pct: { label: "1D historical VaR (95%) %", shortLabel: "1D VaR 95%", category: "Historical / Liquidity", scope: "testing", direction: "max", unit: "%", defaultThreshold: 3 },
  max_drawdown_pct: { label: "Historical backcast max DD %", shortLabel: "Hist Max DD", category: "Historical / Liquidity", scope: "testing", direction: "max", unit: "%", defaultThreshold: 25 },
  days_to_liquidate: { label: "Days to liquidate (10% ADV)", shortLabel: "Exit Days", category: "Historical / Liquidity", scope: "testing", direction: "max", unit: "d", defaultThreshold: 5 },
};

export const RISK_LIMIT_METRIC_ORDER: readonly RiskLimitMetric[] = [
  "actual_drawdown_pct",
  "actual_max_drawdown_pct",
  "actual_vol_pct",
  "min_sharpe",
  "min_alpha_pct",
  "max_weight_pct",
  "gross_exposure_pct",
  "net_exposure_abs_pct",
  "short_exposure_pct",
  "top5_concentration_pct",
  "min_cash_pct",
  "market_beta_abs",
  "var_95_pct",
  "max_drawdown_pct",
  "days_to_liquidate",
];

export const ACTUAL_LIMIT_METRICS: readonly RiskLimitMetric[] = RISK_LIMIT_METRIC_ORDER.filter(
  (m) => RISK_LIMIT_METRICS[m].scope === "actual",
);

export const TESTING_LIMIT_METRICS: readonly RiskLimitMetric[] = RISK_LIMIT_METRIC_ORDER.filter(
  (m) => RISK_LIMIT_METRICS[m].scope === "testing",
);

export function limitScopeOf(metric: RiskLimitMetric): RiskLimitScope {
  return RISK_LIMIT_METRICS[metric].scope;
}

export function partitionRiskLimits<T extends { metric: RiskLimitMetric }>(
  items: readonly T[],
): { actual: T[]; testing: T[] } {
  const actual: T[] = [];
  const testing: T[] = [];
  for (const item of items) {
    if (limitScopeOf(item.metric) === "testing") testing.push(item);
    else actual.push(item);
  }
  return { actual, testing };
}

export interface RiskLimitPreset {
  name: string;
  metric: RiskLimitMetric;
  threshold: number;
  severity: RiskLimitSeverity;
  note: string;
}

export const RISK_LIMIT_PRESETS: readonly RiskLimitPreset[] = [
  { name: "Actual Drawdown <= 10%", metric: "actual_drawdown_pct", threshold: 10, severity: "breach", note: "Actual NAV drawdown from peak" },
  { name: "Min Actual Sharpe >= 0.5", metric: "min_sharpe", threshold: 0.5, severity: "warn", note: "Realised risk-adjusted return floor" },
  { name: "Min Ann. Alpha >= 0%", metric: "min_alpha_pct", threshold: 0, severity: "warn", note: "CAPM alpha vs benchmark floor" },
  { name: "Gross Exposure <= 150%", metric: "gross_exposure_pct", threshold: 150, severity: "breach", note: "Fund leverage cap" },
  { name: "Single Name <= 15%", metric: "max_weight_pct", threshold: 15, severity: "warn", note: "Single-issuer concentration limit" },
  { name: "Min Cash Buffer >= 5%", metric: "min_cash_pct", threshold: 5, severity: "warn", note: "Minimum cash liquidity reserve" },
  { name: "Market Beta <= 1.2x", metric: "market_beta_abs", threshold: 1.2, severity: "warn", note: "Portfolio market sensitivity cap" },
  { name: "1D Hist VaR (95%) <= 3%", metric: "var_95_pct", threshold: 3, severity: "warn", note: "Historical 1D VaR simulation test" },
  { name: "Backcast Max DD <= 25%", metric: "max_drawdown_pct", threshold: 25, severity: "warn", note: "Historical backcast drawdown test" },
  { name: "Exit Liquidity <= 5d", metric: "days_to_liquidate", threshold: 5, severity: "warn", note: "Days to liquidate at 10% ADV" },
];

export type RiskLimitSeverity = "warn" | "breach";

export interface RiskLimit {
  limitId: string;
  name: string;
  metric: RiskLimitMetric;
  threshold: number;
  severity: RiskLimitSeverity;
  active: boolean;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

export interface DailyClosePoint {
  date: string;
  close: number;
}

export interface RiskPositionInput {
  symbol: string;
  name?: string;
  exchange?: string;
  assetClass?: string;
  sector?: string | null;
  industry?: string | null;
  country?: string | null;
  currency: string;
  quantity: number;
  priceLocal?: number | null;
  marketValueGbp: number;
  /** Optional modified duration for rate-sensitive assets. */
  durationYears?: number;
}

export interface VarCvar {
  varPct: number;
  cvarPct: number;
}

export interface PositionRiskRow {
  symbol: string;
  name: string;
  currency: string;
  quantity: number;
  marketValueGbp: number;
  weightPct: number;
  annualVolPct: number | null;
  /** Annualised marginal contribution to portfolio volatility (%). */
  mctrPct: number | null;
  /** 1-day parametric component VaR in GBP. */
  componentVarGbp: number | null;
  /** Share of total 1-day parametric VaR (%). */
  componentVarPct: number | null;
  observations: number;
}

export interface RiskSummary {
  confidence: number;
  observations: number;
  navGbp: number;
  grossExposureGbp: number;
  grossExposurePct: number;
  netExposureGbp: number;
  netExposurePct: number;
  annualVolPct: number;
  annualReturnPct: number;
  sharpe: number | null;
  sortino: number | null;
  maxDrawdownPct: number;
  maxWeightPct: number;
  hhi: number;
  historical1d: VarCvar;
  /** Always 95% 1-day historical VaR/CVaR so limit checks stay consistent when viewing 99%. */
  historical1d95: VarCvar;
  historical10d: VarCvar;
  parametric1d: VarCvar;
  parametric10d: VarCvar;
  monteCarlo1d: VarCvar;
  monteCarlo10d: VarCvar;
  positions: PositionRiskRow[];
}

export interface StressScenario {
  id: string;
  name: string;
  description: string;
  equityShockPct: number;
  /** Optional override shock applied to technology equities (%). */
  techShockPct?: number;
  /** FX shock applied to USD-denominated holdings (USD/GBP % move). */
  fxUsdGbpShockPct: number;
  /** Parallel yield curve shift in basis points. */
  ratesShockBps: number;
}

export interface StressPositionResult {
  symbol: string;
  name: string;
  currency: string;
  marketValueGbp: number;
  equityImpactGbp: number;
  fxImpactGbp: number;
  ratesImpactGbp: number;
  totalImpactGbp: number;
  impactPctOfPosition: number;
  impactPctOfNav: number;
}

export interface StressResult {
  scenario: StressScenario;
  navGbp: number;
  totalImpactGbp: number;
  totalImpactPct: number;
  worstPosition: StressPositionResult | null;
  bestPosition: StressPositionResult | null;
  positions: StressPositionResult[];
}

export type LiquidityTier = "Liquid" | "Watch" | "Illiquid" | "No data";

export interface LiquidityRow {
  symbol: string;
  name: string;
  exchange: string;
  currency: string;
  quantity: number;
  marketValueGbp: number;
  weightPct: number;
  adv20Shares: number | null;
  adv20ValueGbp: number | null;
  pctOfAdv: number | null;
  daysAt10PctAdv: number | null;
  daysAt20PctAdv: number | null;
  tier: LiquidityTier;
}

export interface ActualPerformanceRisk {
  observations: number;
  startDate: string | null;
  endDate: string | null;
  totalReturnPct: number | null;
  annualReturnPct: number | null;
  annualVolPct: number | null;
  sharpe: number | null;
  sortino: number | null;
  calmar: number | null;
  /** Positive % distance below peak (0 when at high-water mark). */
  currentDrawdownPct: number | null;
  /** Positive % worst peak-to-trough drawdown across actual NAV history. */
  maxDrawdownPct: number | null;
  beta: number | null;
  /** Annualised CAPM Jensen alpha (%) vs benchmark. */
  alphaAnnPct: number | null;
  trackingErrorPct: number | null;
  infoRatio: number | null;
  winRatePct: number | null;
  downsideDevPct: number | null;
  skewness: number | null;
  excessKurtosis: number | null;
  benchmarkSymbol: string;
  benchmarkReturnPct: number | null;
}

export type PerfWindowKey = "1W" | "1M" | "3M" | "YTD" | "1Y" | "ALL";

export interface WindowedPerfRow {
  window: PerfWindowKey;
  label: string;
  observations: number;
  returnPct: number | null;
  benchmarkReturnPct: number | null;
  activeReturnPct: number | null;
  annualVolPct: number | null;
  sharpe: number | null;
  sortino: number | null;
  alphaAnnPct: number | null;
  maxDrawdownPct: number | null;
}

export interface PortfolioStructureMetrics {
  top5ConcentrationPct: number;
  shortExposurePct: number;
  netExposureAbsPct: number;
  cashPct: number;
  effectiveN: number;
  diversificationRatio: number | null;
}

export interface CurrentFactorSnapshot {
  marketProxy: string;
  marketBeta: number;
  ratesBeta: number | null;
  industryBetas: { etf: string; sector: string; beta: number }[];
  r2: number;
  systematicPct: number;
  idioPct: number;
  factorAlphaAnnPct: number;
  observations: number;
}

export interface LimitMetrics {
  max_weight_pct: number | null;
  var_95_pct: number | null;
  max_drawdown_pct: number | null;
  gross_exposure_pct: number | null;
  days_to_liquidate: number | null;
  actual_drawdown_pct?: number | null;
  actual_max_drawdown_pct?: number | null;
  actual_vol_pct?: number | null;
  min_sharpe?: number | null;
  min_alpha_pct?: number | null;
  net_exposure_abs_pct?: number | null;
  short_exposure_pct?: number | null;
  top5_concentration_pct?: number | null;
  min_cash_pct?: number | null;
  market_beta_abs?: number | null;
}

export interface LimitBreach {
  limitId: string;
  name: string;
  metric: RiskLimitMetric;
  threshold: number;
  actual: number;
  severity: RiskLimitSeverity;
  direction: RiskLimitDirection;
  excess: number;
  message: string;
}
