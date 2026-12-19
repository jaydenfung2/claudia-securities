export interface RebalModel {
  modelId: string;
  name: string;
  /** Ticker symbol -> target weight percentage (0 to 100). */
  weights: Record<string, number>;
  cashTargetPct: number;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

export interface HoldingInput {
  symbol: string;
  currency?: string;
  quantity: number;
}

export interface DriftRow {
  symbol: string;
  currency: string;
  quantity: number;
  priceGbp: number;
  marketValueGbp: number;
  currentPct: number;
  targetPct: number;
  driftPct: number;
  deltaGbp: number;
  suggestedShares: number;
}

export type OptimizerMethod = "min_var" | "max_sharpe" | "risk_parity" | "black_litterman";

export interface BlackLittermanView {
  assetIdx: number;
  expectedReturn: number;
  confidence: number;
}

export interface OptimizerResult {
  method: OptimizerMethod;
  weights: number[];
  expectedReturn: number;
  volatility: number;
  sharpe: number;
}

export interface FrontierPoint {
  targetReturn: number;
  volatility: number;
  sharpe: number;
  weights: number[];
}

export type LotMethod = "FIFO" | "LIFO" | "HIFO";

export interface TradeInput {
  tradeId: string;
  symbol: string;
  currency?: string;
  side: "buy" | "sell" | "short" | "cover";
  quantity: number;
  price: number;
  fees?: number;
  /** YYYY-MM-DD */
  tradeDate: string;
  status?: string;
}

export interface TaxLot {
  lotId: string;
  tradeId: string;
  symbol: string;
  currency: string;
  acquireDate: string;
  quantity: number;
  remainingQty: number;
  costBasisPerShare: number;
  costBasisTotal: number;
  currentPrice: number;
  marketValue: number;
  unrealisedPnl: number;
  holdingDays: number;
  term: "short" | "long";
}

export interface WashSaleFlag {
  symbol: string;
  sellTradeId: string;
  sellDate: string;
  buyTradeId: string;
  buyDate: string;
  lossAmount: number;
  daysApart: number;
}

export interface RealisedSummary {
  shortTerm: number;
  longTerm: number;
}

export interface TaxLotResult {
  lots: TaxLot[];
  realisedSummary: RealisedSummary;
  washSales: WashSaleFlag[];
}
