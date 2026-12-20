import type { FxRate, Quote } from "@shared/api/market";
import type { Position, Trade } from "@shared/api/types";
import { effectiveBookedTrades, evaluatePortfolio, resolveFxToGbp } from "@shared/portfolio/valuation";

const EPS = 1e-9;

export type CashBucket = "free" | "short_proceeds" | "foreign_cash";

export interface CashBalanceRow {
  key: string;
  account: string;
  bucket: CashBucket;
  currency: string;
  balanceLocal: number;
  avgFxToBase: number | null;
  fxToBase: number;
  fxSource: string;
  valueBase: number;
  weightCashPct: number;
  weightNavPct: number;
  fxPnlBase: number | null;
  fxPnlPct: number | null;
  isNegative: boolean;
  isForeign: boolean;
}

export interface CashSummary {
  baseCurrency: string;
  startingCapitalBase: number;
  totalNavBase: number;
  /** Free cash + segregated short proceeds + net foreign cash (all in base currency). */
  totalCashBase: number;
  /** Unencumbered home-currency free cash (excludes segregated short proceeds). */
  freeCashBase: number;
  /** Segregated proceeds from open short positions. */
  shortProceedsBase: number;
  /** Net mark-to-market value of all foreign cash positions. */
  foreignCashBase: number;
  /** Positive foreign cash balances only (base currency). */
  positiveForeignCashBase: number;
  /** Negative foreign cash overdrafts only (base currency, <= 0). */
  negativeForeignCashBase: number;
  /** Gross positive cash buffer before subtracting foreign cash overdrafts. */
  grossBufferBase: number;
  /** Net spendable cash buffer across all currencies (free cash + net foreign cash, ex short proceeds). */
  netBufferBase: number;
  totalCashPctNav: number;
  grossBufferPctNav: number;
  netBufferPctNav: number;
  rows: CashBalanceRow[];
  currencies: string[];
}

export function isCashPosition(p: Pick<Position, "exchange" | "assetClass" | "symbol">): boolean {
  return (
    p.exchange.toUpperCase() === "CASH" ||
    p.assetClass.toLowerCase() === "cash" ||
    p.symbol.toUpperCase().startsWith("CASH:")
  );
}

export function normaliseCashCurrency(symbol: string, fallbackCurrency: string): string {
  const s = symbol.trim().toUpperCase();
  if (s.startsWith("CASH:")) {
    const stripped = s.slice(5).trim();
    if (stripped) return stripped;
  }
  if (/^[A-Z]{3}$/.test(s)) return s;
  return fallbackCurrency.trim().toUpperCase();
}

export function convertToBase(
  amount: number,
  currency: string,
  baseCurrency: string,
  fx?: Record<string, FxRate>,
  tradeFxRate?: string | null,
): number {
  const rate = resolveFxToGbp(currency, baseCurrency, tradeFxRate, fx);
  return amount * rate;
}

export function normaliseCurrencyBucket(currency: string, baseCurrency: string): string {
  const ccy = currency.trim().toUpperCase();
  const base = baseCurrency.trim().toUpperCase();
  if (ccy === "GBX" && base === "GBP") return "GBP";
  return ccy;
}

export interface AggregateCashInput {
  startingCapital: string | number;
  baseCurrency?: string;
  positions?: readonly Position[];
  trades: readonly Trade[];
  quotes?: Record<string, Quote>;
  fx?: Record<string, FxRate>;
}

/**
 * Aggregates home free cash, segregated short proceeds, and CASH:<CCY> / assetClass="cash"
 * holdings into a unified GBP cash summary. Uses `evaluatePortfolio` as the authoritative
 * trade-ledger source and merges any extra cash positions present in `positions`.
 */
export function aggregateCashBalances(input: AggregateCashInput): CashSummary {
  const base = (input.baseCurrency ?? "GBP").toUpperCase();
  const fx = input.fx ?? {};
  const quotes = input.quotes ?? {};
  const valuation = evaluatePortfolio({
    startingCapital: input.startingCapital,
    baseCurrency: base,
    trades: input.trades,
    quotes,
    fx,
  });

  const seenSecIds = new Set<string>();
  const foreignEntries: Omit<CashBalanceRow, "weightCashPct" | "weightNavPct">[] = [];

  for (const cp of valuation.cashPositions) {
    seenSecIds.add(cp.securityId);
    const ccy = normaliseCashCurrency(cp.symbol, cp.currency);
    const isBase = ccy === base;
    const isGbx = ccy === "GBX" && base === "GBP";
    const rate = isBase ? 1 : isGbx ? 0.01 : cp.livePriceLocal !== null && cp.livePriceLocal > 0 ? cp.livePriceLocal : resolveFxToGbp(ccy, base, null, fx);
    const valueBase = isBase ? cp.quantity : isGbx ? cp.quantity * 0.01 : cp.marketValueGbp;
    foreignEntries.push({
      key: cp.securityId,
      account: `CASH:${ccy}`,
      bucket: "foreign_cash",
      currency: ccy,
      balanceLocal: cp.quantity,
      avgFxToBase: cp.avgCostLocal > 0 ? cp.avgCostLocal : null,
      fxToBase: rate,
      fxSource: isBase || isGbx ? "fixed" : cp.livePriceSource ?? (fx[ccy] ? fx[ccy]!.source : "avco"),
      valueBase,
      fxPnlBase: isBase ? null : cp.unrealisedPnlGbp,
      fxPnlPct: isBase ? null : cp.fxImpactPct,
      isNegative: cp.quantity < -EPS,
      isForeign: !isBase && !isGbx,
    });
  }

  let extraForeignCashBase = 0;
  for (const p of input.positions ?? []) {
    if (!isCashPosition(p) || seenSecIds.has(p.securityId)) continue;
    const qty = Number(p.quantity);
    if (!Number.isFinite(qty) || Math.abs(qty) <= EPS) continue;
    const ccy = normaliseCashCurrency(p.symbol, p.currency);
    const isBase = ccy === base;
    const isGbx = ccy === "GBX" && base === "GBP";
    const fxEntry = fx[ccy];
    const rate = isBase ? 1 : isGbx ? 0.01 : fxEntry && Number(fxEntry.rate) > 0 ? Number(fxEntry.rate) : Number(p.avgCost) > 0 ? Number(p.avgCost) : 1;
    const valueBase = qty * rate;
    const avgCost = Number(p.avgCost);
    const hasAvg = !isBase && Number.isFinite(avgCost) && avgCost > 0;
    const fxPnlBase = hasAvg ? valueBase - qty * avgCost : null;
    const fxPnlPct = hasAvg ? (qty >= 0 ? 1 : -1) * (rate / avgCost - 1) * 100 : null;
    extraForeignCashBase += valueBase;
    foreignEntries.push({
      key: p.securityId,
      account: `CASH:${ccy}`,
      bucket: "foreign_cash",
      currency: ccy,
      balanceLocal: qty,
      avgFxToBase: hasAvg ? avgCost : null,
      fxToBase: rate,
      fxSource: isBase || isGbx ? "fixed" : fxEntry?.source ?? "avco",
      valueBase,
      fxPnlBase,
      fxPnlPct,
      isNegative: qty < -EPS,
      isForeign: !isBase && !isGbx,
    });
  }

  const freeCashBase = valuation.freeCashGbp;
  const shortProceedsBase = valuation.shortProceedsGbp;
  const foreignCashBase = valuation.foreignCashGbp + extraForeignCashBase;
  let positiveForeignCashBase = 0;
  let negativeForeignCashBase = 0;
  for (const row of foreignEntries) {
    if (row.valueBase >= 0) positiveForeignCashBase += row.valueBase;
    else negativeForeignCashBase += row.valueBase;
  }

  const totalCashBase = freeCashBase + shortProceedsBase + foreignCashBase;
  const grossBufferBase = Math.max(0, freeCashBase) + shortProceedsBase + positiveForeignCashBase;
  const netBufferBase = freeCashBase + foreignCashBase;
  const totalNavBase = valuation.totalNavGbp + extraForeignCashBase;
  const cashDenom = Math.abs(totalCashBase) > EPS ? totalCashBase : 0;

  const baseRows: Omit<CashBalanceRow, "weightCashPct" | "weightNavPct">[] = [
    {
      key: `home-free:${base}`,
      account: `Free Cash (${base})`,
      bucket: "free",
      currency: base,
      balanceLocal: freeCashBase,
      avgFxToBase: 1,
      fxToBase: 1,
      fxSource: "fixed",
      valueBase: freeCashBase,
      fxPnlBase: null,
      fxPnlPct: null,
      isNegative: freeCashBase < -EPS,
      isForeign: false,
    },
    {
      key: `home-short:${base}`,
      account: `Short Proceeds (${base}, segregated)`,
      bucket: "short_proceeds",
      currency: base,
      balanceLocal: shortProceedsBase,
      avgFxToBase: 1,
      fxToBase: 1,
      fxSource: "fixed",
      valueBase: shortProceedsBase,
      fxPnlBase: null,
      fxPnlPct: null,
      isNegative: shortProceedsBase < -EPS,
      isForeign: false,
    },
    ...foreignEntries.sort((a, b) => a.currency.localeCompare(b.currency) || a.key.localeCompare(b.key)),
  ];

  const rows: CashBalanceRow[] = baseRows.map((r) => ({
    ...r,
    weightCashPct: cashDenom !== 0 ? (r.valueBase / cashDenom) * 100 : 0,
    weightNavPct: Math.abs(totalNavBase) > EPS ? (r.valueBase / totalNavBase) * 100 : 0,
  }));

  const currencies = [...new Set(rows.map((r) => r.currency))].sort((a, b) =>
    a === base ? -1 : b === base ? 1 : a.localeCompare(b),
  );

  return {
    baseCurrency: base,
    startingCapitalBase: valuation.startingCapitalGbp,
    totalNavBase,
    totalCashBase,
    freeCashBase,
    shortProceedsBase,
    foreignCashBase,
    positiveForeignCashBase,
    negativeForeignCashBase,
    grossBufferBase,
    netBufferBase,
    totalCashPctNav: Math.abs(totalNavBase) > EPS ? (totalCashBase / totalNavBase) * 100 : 0,
    grossBufferPctNav: Math.abs(totalNavBase) > EPS ? (grossBufferBase / totalNavBase) * 100 : 0,
    netBufferPctNav: Math.abs(totalNavBase) > EPS ? (netBufferBase / totalNavBase) * 100 : 0,
    rows,
    currencies,
  };
}

export interface SettlementTradeItem {
  tradeId: string;
  symbol: string;
  exchange: string;
  side: Trade["side"];
  status: "booked" | "proposed";
  quantity: number;
  price: number;
  fees: number;
  currency: string;
  normCurrency: string;
  tradeDate: string;
  settleDate: string;
  /** Signed local cash flow: negative for buy/cover, positive for sell/short. */
  cashFlowLocal: number;
  /** Signed cash flow converted to base currency. */
  cashFlowBase: number;
  fxToBase: number;
}

export interface SettlementBucket {
  settleDate: string;
  daysOut: number;
  trades: SettlementTradeItem[];
  bookedCount: number;
  proposedCount: number;
  /** Net cash flow grouped by currency (GBX normalised into GBP at 0.01). */
  netByCurrency: Record<string, number>;
  bookedNetBase: number;
  proposedNetBase: number;
  netBase: number;
  cumulativeBase: number;
}

export interface SettlementLadder {
  baseCurrency: string;
  today: string;
  buckets: SettlementBucket[];
  totalInflowBase: number;
  totalOutflowBase: number;
  totalNetBase: number;
  bookedTradeCount: number;
  proposedTradeCount: number;
}

function calendarDaysBetween(fromDay: string, toDay: string): number {
  const from = Date.parse(`${fromDay}T00:00:00Z`);
  const to = Date.parse(`${toDay}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.round((to - from) / 86_400_000);
}

export interface BuildSettlementInput {
  trades: readonly Trade[];
  today: string;
  baseCurrency?: string;
  fx?: Record<string, FxRate>;
  statusFilter?: "all" | "booked" | "proposed";
}

/**
 * Groups unsettled booked and proposed trades with `settleDate >= today` into a
 * chronological T+N settlement ladder. Excludes superseded booked trades and linked
 * auto-generated CASH legs to prevent double-counting.
 */
export function buildSettlementLadder(input: BuildSettlementInput): SettlementLadder {
  const base = (input.baseCurrency ?? "GBP").toUpperCase();
  const fx = input.fx ?? {};
  const filter = input.statusFilter ?? "all";

  const superseded = new Set<string>();
  for (const t of input.trades) {
    if (t.status === "booked" && t.supersedes) superseded.add(t.supersedes);
  }
  const effectiveBookedIds = new Set(effectiveBookedTrades(input.trades).map((t) => t.tradeId));

  const items: SettlementTradeItem[] = [];
  for (const t of input.trades) {
    if (t.status !== "booked" && t.status !== "proposed") continue;
    if (filter !== "all" && t.status !== filter) continue;
    if (t.status === "booked" && (superseded.has(t.tradeId) || !effectiveBookedIds.has(t.tradeId))) continue;
    if (!t.settleDate || t.settleDate < input.today) continue;
    // Linked CASH:<CCY> settlement legs mirror their parent trade; exclude to avoid double-counting.
    if (t.exchange.toUpperCase() === "CASH" && t.linkedTradeId) continue;

    const qty = Number(t.quantity);
    const px = Number(t.price);
    const fees = Number(t.fees) || 0;
    if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(px) || px < 0) continue;

    const grossLocal = qty * px;
    const cashFlowLocal =
      t.side === "buy" || t.side === "cover" ? -(grossLocal + fees) : grossLocal - fees;
    const isCash = t.exchange.toUpperCase() === "CASH";
    const fxToBase = isCash ? 1 : resolveFxToGbp(t.currency, base, t.fxRate, fx);
    const cashFlowBase = cashFlowLocal * fxToBase;
    const normCurrency = isCash ? base : normaliseCurrencyBucket(t.currency, base);

    items.push({
      tradeId: t.tradeId,
      symbol: t.symbol,
      exchange: t.exchange,
      side: t.side,
      status: t.status,
      quantity: qty,
      price: px,
      fees,
      currency: t.currency.toUpperCase(),
      normCurrency,
      tradeDate: t.tradeDate,
      settleDate: t.settleDate,
      cashFlowLocal,
      cashFlowBase,
      fxToBase,
    });
  }

  items.sort(
    (a, b) =>
      a.settleDate.localeCompare(b.settleDate) ||
      a.status.localeCompare(b.status) ||
      a.symbol.localeCompare(b.symbol) ||
      a.tradeId.localeCompare(b.tradeId),
  );

  const grouped = new Map<string, SettlementTradeItem[]>();
  for (const item of items) {
    const list = grouped.get(item.settleDate);
    if (list) list.push(item);
    else grouped.set(item.settleDate, [item]);
  }

  const buckets: SettlementBucket[] = [];
  let cumulativeBase = 0;
  let totalInflowBase = 0;
  let totalOutflowBase = 0;
  let totalNetBase = 0;
  let bookedTradeCount = 0;
  let proposedTradeCount = 0;

  for (const [settleDate, bucketTrades] of grouped.entries()) {
    const netByCurrency: Record<string, number> = {};
    let bookedNetBase = 0;
    let proposedNetBase = 0;
    let bookedCount = 0;
    let proposedCount = 0;

    for (const tr of bucketTrades) {
      const flowInBucketCcy =
        tr.currency === "GBX" && tr.normCurrency === "GBP" ? tr.cashFlowLocal * 0.01 : tr.exchange.toUpperCase() === "CASH" ? tr.cashFlowBase : tr.cashFlowLocal;
      netByCurrency[tr.normCurrency] = (netByCurrency[tr.normCurrency] ?? 0) + flowInBucketCcy;

      if (tr.status === "booked") {
        bookedCount += 1;
        bookedTradeCount += 1;
        bookedNetBase += tr.cashFlowBase;
      } else {
        proposedCount += 1;
        proposedTradeCount += 1;
        proposedNetBase += tr.cashFlowBase;
      }

      if (tr.cashFlowBase >= 0) totalInflowBase += tr.cashFlowBase;
      else totalOutflowBase += tr.cashFlowBase;
    }

    const netBase = bookedNetBase + proposedNetBase;
    cumulativeBase += netBase;
    totalNetBase += netBase;

    buckets.push({
      settleDate,
      daysOut: calendarDaysBetween(input.today, settleDate),
      trades: bucketTrades,
      bookedCount,
      proposedCount,
      netByCurrency,
      bookedNetBase,
      proposedNetBase,
      netBase,
      cumulativeBase,
    });
  }

  return {
    baseCurrency: base,
    today: input.today,
    buckets,
    totalInflowBase,
    totalOutflowBase,
    totalNetBase,
    bookedTradeCount,
    proposedTradeCount,
  };
}

export interface FxSweepSuggestion {
  currency: string;
  baseCurrency: string;
  /** Current negative cash balance in local currency (< 0). */
  deficitLocal: number;
  /** Exact positive units needed to return the account to 0. */
  exactUnits: number;
  /** Units rounded up to 2 decimal places so the account does not remain slightly negative. */
  suggestedUnits: number;
  /** Base currency per 1 unit of foreign currency. */
  spotFxToBase: number;
  rateSource: "live" | "avco" | "fallback";
  estimatedCostBase: number;
  tradeParams: {
    command: "TRADE";
    subpage: "FX";
    options: {
      ccy: string;
      side: "buy";
      qty: string;
    };
  };
  commandPreview: string;
}

export interface FxSweepPlan {
  baseCurrency: string;
  suggestions: FxSweepSuggestion[];
  totalCoverCostBase: number;
  freeCashBase: number;
  remainingFreeCashBase: number;
  canCoverAll: boolean;
}

/**
 * Detects negative foreign cash legs and calculates exact TRADE FX buy sweep orders
 * needed to flatten them back to zero using live FX spot rates.
 */
export function computeFxSweeps(input: {
  summary: CashSummary;
  fx?: Record<string, FxRate>;
}): FxSweepPlan {
  const { summary, fx = {} } = input;
  const base = summary.baseCurrency.toUpperCase();
  const suggestions: FxSweepSuggestion[] = [];
  let totalCoverCostBase = 0;

  for (const row of summary.rows) {
    if (!row.isForeign || row.balanceLocal >= -EPS) continue;
    const ccy = row.currency.toUpperCase();
    const liveEntry = fx[ccy];
    const liveNum = liveEntry ? Number(liveEntry.rate) : NaN;
    let spotFxToBase: number;
    let rateSource: FxSweepSuggestion["rateSource"];

    if (Number.isFinite(liveNum) && liveNum > 0) {
      spotFxToBase = liveNum;
      rateSource = "live";
    } else if (Number.isFinite(row.fxToBase) && row.fxToBase > 0) {
      spotFxToBase = row.fxToBase;
      rateSource = row.fxSource === "avco" ? "avco" : "fallback";
    } else {
      spotFxToBase = 1;
      rateSource = "fallback";
    }

    const exactUnits = Math.abs(row.balanceLocal);
    const suggestedUnits = Math.ceil(exactUnits * 100 - 1e-9) / 100;
    const qty = suggestedUnits.toFixed(2);
    const estimatedCostBase = suggestedUnits * spotFxToBase;
    totalCoverCostBase += estimatedCostBase;

    suggestions.push({
      currency: ccy,
      baseCurrency: base,
      deficitLocal: row.balanceLocal,
      exactUnits,
      suggestedUnits,
      spotFxToBase,
      rateSource,
      estimatedCostBase,
      tradeParams: {
        command: "TRADE",
        subpage: "FX",
        options: {
          ccy,
          side: "buy",
          qty,
        },
      },
      commandPreview: `TRADE FX ccy=${ccy} side=buy qty=${qty}`,
    });
  }

  suggestions.sort((a, b) => b.estimatedCostBase - a.estimatedCostBase || a.currency.localeCompare(b.currency));

  const freeCashBase = summary.freeCashBase;
  const remainingFreeCashBase = freeCashBase - totalCoverCostBase;

  return {
    baseCurrency: base,
    suggestions,
    totalCoverCostBase,
    freeCashBase,
    remainingFreeCashBase,
    canCoverAll: remainingFreeCashBase >= -EPS,
  };
}
