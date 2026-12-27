export type RiskLimitMetric =
  | "max_weight_pct"
  | "var_95_pct"
  | "max_drawdown_pct"
  | "gross_exposure_pct"
  | "days_to_liquidate";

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

export interface LimitMetrics {
  max_weight_pct: number | null;
  var_95_pct: number | null;
  max_drawdown_pct: number | null;
  gross_exposure_pct: number | null;
  days_to_liquidate: number | null;
}

export interface LimitBreach {
  limitId: string;
  name: string;
  metric: RiskLimitMetric;
  threshold: number;
  actual: number;
  severity: RiskLimitSeverity;
  excess: number;
  message: string;
}
