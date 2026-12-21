import type { Bar, FxRate, Quote } from "@shared/api/market";
import type { SizingMode, Trade } from "@shared/api/types";

export interface ValuatedPosition {
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  currency: string;
  isCash: boolean;
  /** Signed shares: negative means short. 0 when closed. */
  quantity: number;
  side: "LONG" | "SHORT" | "FLAT";
  avgCostLocal: number;
  avgCostGbp: number;
  totalCostGbp: number;
  livePriceLocal: number | null;
  livePriceSource: string | null;
  liveFxToGbp: number | null;
  marketValueGbp: number;
  weightNavPct: number;
  unrealisedPnlGbp: number;
  unrealisedPnlPct: number;
  realisedPnlGbp: number;
  totalPnlGbp: number;
  /** Local-currency price change vs AVCO (%). */
  localReturnPct: number | null;
  /** FX contribution vs trade-date AVCO FX (%). */
  fxImpactPct: number | null;
  /** Combined GBP return vs GBP AVCO (%). */
  totalGbpReturnPct: number | null;
}

export interface PortfolioValuation {
  startingCapitalGbp: number;
  totalNavGbp: number;
  /** Home currency free cash (excludes segregated short proceeds). */
  freeCashGbp: number;
  /** Segregated proceeds from open short positions (released upon cover). */
  shortProceedsGbp: number;
  /** Mark-to-market GBP value of all open CASH:<CCY> foreign cash holdings. */
  foreignCashGbp: number;
  longMarketValueGbp: number;
  shortMarketValueGbp: number;
  /** Counts foreign CASH:<CCY> positions inside headline exposure. */
  grossExposureGbp: number;
  grossExposurePct: number;
  netExposureGbp: number;
  netExposurePct: number;
  totalRealisedPnlGbp: number;
  totalUnrealisedPnlGbp: number;
  totalPnlGbp: number;
  totalReturnGbp: number;
  totalReturnPct: number;
  cashAllocPctOfCapital: number;
  openPositions: ValuatedPosition[];
  closedPositions: ValuatedPosition[];
  cashPositions: ValuatedPosition[];
  allOpenPositions: ValuatedPosition[];
  currencyBreakdown: { currency: string; valueGbp: number; weightNavPct: number }[];
}

export interface EvaluatePortfolioInput {
  startingCapital: string | number;
  baseCurrency?: string;
  trades: readonly Trade[];
  quotes?: Record<string, Quote>;
  fx?: Record<string, FxRate>;
}

/** Filters to effective booked trades (not cancelled, amended, or superseded by a booked trade). */
export function effectiveBookedTrades(trades: readonly Trade[]): Trade[] {
  const superseded = new Set<string>();
  for (const t of trades) {
    if (t.status === "booked" && t.supersedes) superseded.add(t.supersedes);
  }
  return trades
    .filter((t) => t.status === "booked" && !superseded.has(t.tradeId))
    .sort(
      (a, b) =>
        a.tradeDate.localeCompare(b.tradeDate) ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.tradeId.localeCompare(b.tradeId),
    );
}

/** Resolves FX rate (GBP per 1 unit of trade currency). */
export function resolveFxToGbp(
  currency: string,
  baseCurrency: string,
  tradeFxRate?: string | null,
  liveFx?: Record<string, FxRate>,
): number {
  const ccy = currency.toUpperCase();
  const base = baseCurrency.toUpperCase();
  if (ccy === base) return 1;
  if (ccy === "GBX" && base === "GBP") return 0.01;
  const tFx = tradeFxRate ? Number(tradeFxRate) : NaN;
  if (Number.isFinite(tFx) && tFx > 0) return tFx;
  const lFx = liveFx?.[ccy] ? Number(liveFx[ccy]!.rate) : NaN;
  if (Number.isFinite(lFx) && lFx > 0) return lFx;
  return 1;
}

interface LedgerState {
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  currency: string;
  isCash: boolean;
  qty: number;
  costLocal: number;
  costGbp: number;
  realisedGbp: number;
  lastFxToGbp: number;
}

const EPS = 1e-12;

export function evaluatePortfolio(input: EvaluatePortfolioInput): PortfolioValuation {
  const base = (input.baseCurrency ?? "GBP").toUpperCase();
  const startingCapitalGbp = Number(input.startingCapital) || 10_000;
  const liveQuotes = input.quotes ?? {};
  const liveFx = input.fx ?? {};

  const ordered = effectiveBookedTrades(input.trades);
  const states = new Map<string, LedgerState>();
  let freeCashGbp = startingCapitalGbp;
  let shortProceedsGbp = 0;

  for (const t of ordered) {
    const qty = Number(t.quantity);
    const pxLocal = Number(t.price);
    const feesLocal = Number(t.fees) || 0;
    if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(pxLocal) || pxLocal < 0) continue;

    const isCash = t.exchange.toUpperCase() === "CASH";
    const fxRate = isCash ? 1 : resolveFxToGbp(t.currency, base, t.fxRate, liveFx);
    const pxGbp = pxLocal * fxRate;
    const feesGbp = feesLocal * fxRate;
    const notionalGbp = qty * pxGbp;
    const notionalLocal = qty * pxLocal;

    const isLinkedSettlement = isCash && Boolean(t.linkedTradeId);
    // Linked FX purchases fund the debit. Charge base cash exactly once, even if the debit sorts first.
    if (isLinkedSettlement && t.fxPolicy === "funding") freeCashGbp -= notionalGbp;
    const settlesHome =
      !isLinkedSettlement &&
      (isCash ||
        !t.settlementCurrency ||
        t.settlementCurrency.toUpperCase() === base ||
        t.currency.toUpperCase() === base ||
        t.currency.toUpperCase() === "GBX");

    const st =
      states.get(t.securityId) ??
      {
        securityId: t.securityId,
        symbol: t.symbol,
        exchange: t.exchange,
        name: t.name,
        currency: t.currency,
        isCash,
        qty: 0,
        costLocal: 0,
        costGbp: 0,
        realisedGbp: 0,
        lastFxToGbp: fxRate,
      };
    st.lastFxToGbp = fxRate;

    const delta = t.side === "buy" || t.side === "cover" ? qty : -qty;
    st.realisedGbp -= feesGbp;

    // Fees reduce free cash when settled in base currency.
    if (settlesHome) freeCashGbp -= feesGbp;

    const openSign = Math.abs(st.qty) < EPS ? 0 : st.qty > 0 ? 1 : -1;
    const deltaSign = delta > 0 ? 1 : -1;

    if (openSign === 0 || openSign === deltaSign) {
      // Opening or adding in the same direction.
      st.qty += delta;
      st.costLocal += notionalLocal;
      st.costGbp += notionalGbp;
      if (settlesHome) {
        if (deltaSign > 0) freeCashGbp -= notionalGbp;
        else shortProceedsGbp += notionalGbp;
      }
    } else {
      // Trading against existing position: close first, then optional flip.
      const held = Math.abs(st.qty);
      const closing = Math.min(qty, held);
      const frac = closing / held;
      const closedCostLocal = frac >= 1 - EPS ? st.costLocal : st.costLocal * frac;
      const closedCostGbp = frac >= 1 - EPS ? st.costGbp : st.costGbp * frac;
      const closedValueGbp = closing * pxGbp;

      if (openSign > 0) {
        // Closing long
        const pnlGbp = closedValueGbp - closedCostGbp;
        st.realisedGbp += pnlGbp;
        if (settlesHome) freeCashGbp += closedValueGbp;
      } else {
        // Covering short: release proportional short proceeds and post realised P&L to free cash.
        const pnlGbp = closedCostGbp - closedValueGbp;
        st.realisedGbp += pnlGbp;
        if (settlesHome) {
          shortProceedsGbp = Math.max(0, shortProceedsGbp - closedCostGbp);
          freeCashGbp += pnlGbp;
        }
      }

      const remCostLocal = st.costLocal - closedCostLocal;
      const remCostGbp = st.costGbp - closedCostGbp;
      const excess = qty - closing;

      if (excess <= EPS) {
        st.qty = Math.abs(st.qty + delta) <= EPS ? 0 : st.qty + delta;
        st.costLocal = st.qty === 0 ? 0 : remCostLocal;
        st.costGbp = st.qty === 0 ? 0 : remCostGbp;
      } else {
        // Flipped through zero: excess opens opposite side at trade price.
        const excessGbp = excess * pxGbp;
        st.qty = deltaSign < 0 ? -excess : excess;
        st.costLocal = excess * pxLocal;
        st.costGbp = excessGbp;
        if (settlesHome) {
          if (deltaSign < 0) shortProceedsGbp += excessGbp;
          else freeCashGbp -= excessGbp;
        }
      }
    }

    states.set(t.securityId, st);
  }

  let longMarketValueGbp = 0;
  let shortMarketValueGbp = 0;
  let foreignCashGbp = 0;
  let totalRealisedPnlGbp = 0;
  let totalUnrealisedPnlGbp = 0;

  const rawRows: ValuatedPosition[] = [];
  for (const st of states.values()) {
    totalRealisedPnlGbp += st.realisedGbp;
    const isClosed = Math.abs(st.qty) <= EPS;
    const held = Math.abs(st.qty);
    const avgCostLocal = isClosed ? 0 : st.costLocal / held;
    const avgCostGbp = isClosed ? 0 : st.costGbp / held;
    const avgFxToGbp = avgCostLocal > EPS ? avgCostGbp / avgCostLocal : st.lastFxToGbp;

    const q = liveQuotes[st.securityId];
    let livePriceLocal: number | null = null;
    let livePriceSource: string | null = null;
    let liveFxToGbp: number | null;

    if (st.isCash) {
      const ccy = st.symbol.toUpperCase();
      const fxEntry = liveFx[ccy];
      const fxVal = ccy === base ? 1 : fxEntry ? Number(fxEntry.rate) : q ? Number(q.price) : avgCostLocal;
      livePriceLocal = Number.isFinite(fxVal) && fxVal > 0 ? fxVal : avgCostLocal;
      livePriceSource = fxEntry?.source ?? q?.source ?? "avco";
      liveFxToGbp = 1;
    } else {
      const qPx = q ? Number(q.price) : NaN;
      if (Number.isFinite(qPx) && qPx > 0) {
        livePriceLocal = qPx;
        livePriceSource = q!.source;
      } else if (!isClosed) {
        livePriceLocal = avgCostLocal;
        livePriceSource = "avco";
      }
      liveFxToGbp = resolveFxToGbp(st.currency, base, null, liveFx);
      if (!liveFx[st.currency.toUpperCase()] && st.currency.toUpperCase() !== base && st.currency.toUpperCase() !== "GBX") {
        liveFxToGbp = avgFxToGbp;
      }
    }

    const signedCostGbp = isClosed ? 0 : st.qty > 0 ? st.costGbp : -st.costGbp;
    const priceGbp = livePriceLocal !== null && liveFxToGbp !== null ? livePriceLocal * liveFxToGbp : avgCostGbp;
    const marketValueGbp = isClosed ? 0 : st.qty * priceGbp;
    const unrealisedPnlGbp = isClosed ? 0 : marketValueGbp - signedCostGbp;
    const unrealisedPnlPct = !isClosed && st.costGbp > EPS ? (unrealisedPnlGbp / st.costGbp) * 100 : 0;

    if (!isClosed) {
      if (marketValueGbp >= 0) longMarketValueGbp += marketValueGbp;
      else shortMarketValueGbp += Math.abs(marketValueGbp);
      if (st.isCash) foreignCashGbp += marketValueGbp;
      totalUnrealisedPnlGbp += unrealisedPnlGbp;
    }

    const dir = st.qty >= 0 ? 1 : -1;
    let localReturnPct: number | null = null;
    let fxImpactPct: number | null = null;
    let totalGbpReturnPct: number | null = null;
    if (!isClosed && avgCostLocal > EPS && livePriceLocal !== null && liveFxToGbp !== null) {
      if (st.isCash) {
        localReturnPct = 0;
        fxImpactPct = dir * ((livePriceLocal / avgCostLocal) - 1) * 100;
        totalGbpReturnPct = fxImpactPct;
      } else {
        const localRatio = livePriceLocal / avgCostLocal;
        const fxRatio = avgFxToGbp > EPS ? liveFxToGbp / avgFxToGbp : 1;
        const gbpRatio = localRatio * fxRatio;
        localReturnPct = dir * (localRatio - 1) * 100;
        fxImpactPct = dir * (fxRatio - 1) * 100;
        totalGbpReturnPct = dir * (gbpRatio - 1) * 100;
      }
    }

    rawRows.push({
      securityId: st.securityId,
      symbol: st.symbol,
      exchange: st.exchange,
      name: st.name,
      currency: st.isCash ? st.symbol : st.currency,
      isCash: st.isCash,
      quantity: isClosed ? 0 : st.qty,
      side: isClosed ? "FLAT" : st.qty > 0 ? "LONG" : "SHORT",
      avgCostLocal,
      avgCostGbp,
      totalCostGbp: isClosed ? 0 : st.costGbp,
      livePriceLocal,
      livePriceSource,
      liveFxToGbp,
      marketValueGbp,
      weightNavPct: 0,
      unrealisedPnlGbp,
      unrealisedPnlPct,
      realisedPnlGbp: st.realisedGbp,
      totalPnlGbp: unrealisedPnlGbp + st.realisedGbp,
      localReturnPct,
      fxImpactPct,
      totalGbpReturnPct,
    });
  }

  // Headline Gross & Net Exposure include foreign CASH:<CCY> positions (user rule #4).
  const grossExposureGbp = longMarketValueGbp + shortMarketValueGbp;
  const netExposureGbp = longMarketValueGbp - shortMarketValueGbp;
  const totalNavGbp = freeCashGbp + shortProceedsGbp + netExposureGbp;
  const totalPnlGbp = totalRealisedPnlGbp + totalUnrealisedPnlGbp;
  const totalReturnGbp = totalNavGbp - startingCapitalGbp;
  const totalReturnPct = startingCapitalGbp > EPS ? (totalReturnGbp / startingCapitalGbp) * 100 : 0;
  const cashAllocPctOfCapital = startingCapitalGbp > EPS ? (freeCashGbp / startingCapitalGbp) * 100 : 0;
  const grossExposurePct = totalNavGbp > EPS ? (grossExposureGbp / totalNavGbp) * 100 : 0;
  const netExposurePct = totalNavGbp > EPS ? (netExposureGbp / totalNavGbp) * 100 : 0;

  const withWeights = rawRows
    .map((r) => ({
      ...r,
      weightNavPct: totalNavGbp > EPS ? (r.marketValueGbp / totalNavGbp) * 100 : 0,
    }))
    .sort((a, b) => a.symbol.localeCompare(b.symbol) || a.exchange.localeCompare(b.exchange));

  const openPositions = withWeights.filter((p) => !p.isCash && p.side !== "FLAT");
  const cashPositions = withWeights.filter((p) => p.isCash && p.side !== "FLAT");
  const closedPositions = withWeights.filter((p) => p.side === "FLAT");
  const allOpenPositions = withWeights.filter((p) => p.side !== "FLAT");

  const ccyMap = new Map<string, number>();
  ccyMap.set(base, freeCashGbp + shortProceedsGbp);
  for (const p of allOpenPositions) {
    const key = p.currency === "GBX" ? "GBP" : p.currency.toUpperCase();
    ccyMap.set(key, (ccyMap.get(key) ?? 0) + p.marketValueGbp);
  }
  const currencyBreakdown = [...ccyMap.entries()]
    .map(([currency, valueGbp]) => ({
      currency,
      valueGbp,
      weightNavPct: totalNavGbp > EPS ? (valueGbp / totalNavGbp) * 100 : 0,
    }))
    .sort((a, b) => Math.abs(b.valueGbp) - Math.abs(a.valueGbp));

  return {
    startingCapitalGbp,
    totalNavGbp,
    freeCashGbp,
    shortProceedsGbp,
    foreignCashGbp,
    longMarketValueGbp,
    shortMarketValueGbp,
    grossExposureGbp,
    grossExposurePct,
    netExposureGbp,
    netExposurePct,
    totalRealisedPnlGbp,
    totalUnrealisedPnlGbp,
    totalPnlGbp,
    totalReturnGbp,
    totalReturnPct,
    cashAllocPctOfCapital,
    openPositions,
    closedPositions,
    cashPositions,
    allOpenPositions,
    currencyBreakdown,
  };
}

export interface SizingResult {
  shares: number;
  localNotional: number;
  gbpNotional: number;
  pctNav: number;
  pctCapital: number;
}

/** Syncs all four paper-trade sizing inputs against live price, FX, NAV, and starting capital. */
export function computeSizing(params: {
  mode: SizingMode;
  value: number;
  priceLocal: number;
  fxRateToGbp: number;
  navGbp: number;
  startingCapitalGbp: number;
}): SizingResult | null {
  const { mode, value, priceLocal, fxRateToGbp, navGbp, startingCapitalGbp } = params;
  if (!Number.isFinite(value) || value < 0 || !Number.isFinite(priceLocal) || priceLocal <= 0 || !Number.isFinite(fxRateToGbp) || fxRateToGbp <= 0) {
    return null;
  }
  const priceGbp = priceLocal * fxRateToGbp;
  let gbpNotional: number;
  let shares: number;
  if (mode === "shares") {
    shares = value;
    gbpNotional = shares * priceGbp;
  } else if (mode === "gbp_notional") {
    gbpNotional = value;
    shares = gbpNotional / priceGbp;
  } else if (mode === "pct_nav") {
    gbpNotional = (value / 100) * Math.max(0, navGbp);
    shares = gbpNotional / priceGbp;
  } else {
    gbpNotional = (value / 100) * Math.max(0, startingCapitalGbp);
    shares = gbpNotional / priceGbp;
  }
  return {
    shares,
    localNotional: shares * priceLocal,
    gbpNotional,
    pctNav: navGbp > EPS ? (gbpNotional / navGbp) * 100 : 0,
    pctCapital: startingCapitalGbp > EPS ? (gbpNotional / startingCapitalGbp) * 100 : 0,
  };
}

export interface HistoricalCurvePoint {
  date: string;
  navGbp: number;
  freeCashGbp: number;
  shortProceedsGbp: number;
  longGbp: number;
  shortGbp: number;
  grossGbp: number;
  netGbp: number;
  twrIndex: number;
}

function lastBarCloseAtOrBefore(bars: readonly Bar[] | undefined, date: string): number | null {
  if (!bars || bars.length === 0) return null;
  let lo = 0;
  let hi = bars.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((bars[mid]?.date ?? "") <= date) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans >= 0 ? bars[ans]!.close : null;
}

/**
 * Reconstructs daily cash-adjusted NAV, exposures, and TWR index starting from `startingCapital`,
 * eliminating false return spikes when deploying cash into securities.
 */
export function buildHistoricalPortfolioCurve(params: {
  startingCapital: string | number;
  baseCurrency?: string;
  inceptionDate?: string | null;
  trades: readonly Trade[];
  dates: readonly string[];
  posBarsBySecId: Record<string, Bar[]>;
  fxBarsByCcy: Record<string, Bar[]>;
  liveFx?: Record<string, FxRate>;
}): HistoricalCurvePoint[] {
  const base = (params.baseCurrency ?? "GBP").toUpperCase();
  const startingCap = Number(params.startingCapital) || 10_000;
  const trades = effectiveBookedTrades(params.trades);
  const dates = params.dates
    .filter((d) => !params.inceptionDate || d >= params.inceptionDate)
    .sort();
  if (dates.length === 0) return [];

  const sortCleanBars = (bars: readonly Bar[] | undefined): Bar[] =>
    (bars ?? [])
      .filter((b) => Number.isFinite(b.close) && b.close > 0)
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date));

  const sortedPosBars: Record<string, Bar[]> = {};
  for (const [secId, bars] of Object.entries(params.posBarsBySecId)) {
    sortedPosBars[secId] = sortCleanBars(bars);
  }
  const sortedFxBars: Record<string, Bar[]> = {};
  for (const [ccy, bars] of Object.entries(params.fxBarsByCcy)) {
    sortedFxBars[ccy.toUpperCase()] = sortCleanBars(bars);
  }

  const out: HistoricalCurvePoint[] = [];
  for (const d of dates) {
    const upToDate = trades.filter((t) => t.tradeDate <= d);
    const dayQuotes: Record<string, Quote> = {};
    const dayFx: Record<string, FxRate> = { ...(params.liveFx ?? {}) };

    // Populate date-matched FX bars when available.
    for (const [ccy, bars] of Object.entries(sortedFxBars)) {
      const rate = lastBarCloseAtOrBefore(bars, d);
      if (rate !== null && rate > 0) {
        dayFx[ccy] = { rate: String(rate), asOf: `${d}T00:00:00Z`, source: "yahoo", stale: false };
      }
    }

    // Populate date-matched security bars when available; fall back to the most recent trade price on or before d.
    const seenSecs = new Set<string>();
    for (let i = upToDate.length - 1; i >= 0; i--) {
      const t = upToDate[i]!;
      if (seenSecs.has(t.securityId)) continue;
      seenSecs.add(t.securityId);
      if (t.exchange.toUpperCase() === "CASH") continue;
      const px = lastBarCloseAtOrBefore(sortedPosBars[t.securityId], d);
      const usePx = px !== null && px > 0 ? px : Number(t.price);
      if (Number.isFinite(usePx) && usePx > 0) {
        dayQuotes[t.securityId] = {
          price: String(usePx),
          previousClose: null,
          currency: t.currency,
          asOf: `${d}T00:00:00Z`,
          source: "yahoo",
          marketOpen: null,
          stale: false,
        };
      }
    }

    const snap = evaluatePortfolio({
      startingCapital: startingCap,
      baseCurrency: base,
      trades: upToDate,
      quotes: dayQuotes,
      fx: dayFx,
    });
    const twrIndex = startingCap > EPS ? (snap.totalNavGbp / startingCap) * 100 : 100;
    out.push({
      date: d,
      navGbp: snap.totalNavGbp,
      freeCashGbp: snap.freeCashGbp,
      shortProceedsGbp: snap.shortProceedsGbp,
      longGbp: snap.longMarketValueGbp,
      shortGbp: snap.shortMarketValueGbp,
      grossGbp: snap.grossExposureGbp,
      netGbp: snap.netExposureGbp,
      twrIndex,
    });
  }
  return out;
}
