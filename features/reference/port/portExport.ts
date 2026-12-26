import { api, type Bar, type Trade } from "@shared/api";
import type { HistoricalCurvePoint, PortfolioValuation, ValuatedPosition } from "@shared/portfolio/valuation";
import { buildCsv, type Column } from "@shared/ui";

const EPS = 1e-12;
const TRADE_PAGE_SIZE = 200;
const MAX_TRADE_PAGES = 100;

interface HoldingsExportRow {
  type: "EQUITY" | "CASH";
  side: string;
  symbol: string;
  name: string;
  exchange: string;
  currency: string;
  shares: number;
  avgCostLocal: number;
  avgCostGbp: number;
  livePriceLocal: number | null;
  liveFxToGbp: number | null;
  marketValueGbp: number;
  weightNavPct: number;
  unrealisedPnlGbp: number;
  unrealisedPnlPct: number;
  realisedPnlGbp: number;
  localReturnPct: number | null;
  fxImpactPct: number | null;
  totalGbpReturnPct: number | null;
}

const fmtFixed = (n: number | null, digits: number): string =>
  n !== null && Number.isFinite(n) ? n.toFixed(digits) : "";

const HOLDINGS_EXPORT_COLUMNS: Column<HoldingsExportRow>[] = [
  { key: "type", header: "Type", render: (r) => r.type, csvValue: (r) => r.type },
  { key: "side", header: "Side", render: (r) => r.side, csvValue: (r) => r.side },
  { key: "symbol", header: "Symbol", render: (r) => r.symbol, csvValue: (r) => r.symbol },
  { key: "name", header: "Name", render: (r) => r.name, csvValue: (r) => r.name },
  { key: "exchange", header: "Exchange", render: (r) => r.exchange, csvValue: (r) => r.exchange },
  { key: "currency", header: "Ccy", render: (r) => r.currency, csvValue: (r) => r.currency },
  { key: "shares", header: "Shares", numeric: true, render: (r) => r.shares, csvValue: (r) => fmtFixed(r.shares, 4) },
  { key: "avgCostLocal", header: "Local AVCO", numeric: true, render: (r) => r.avgCostLocal, csvValue: (r) => fmtFixed(r.avgCostLocal, 4) },
  { key: "avgCostGbp", header: "GBP AVCO", numeric: true, render: (r) => r.avgCostGbp, csvValue: (r) => fmtFixed(r.avgCostGbp, 4) },
  { key: "livePriceLocal", header: "Live Px", numeric: true, render: (r) => r.livePriceLocal, csvValue: (r) => fmtFixed(r.livePriceLocal, 4) },
  { key: "liveFxToGbp", header: "FX to GBP", numeric: true, render: (r) => r.liveFxToGbp, csvValue: (r) => fmtFixed(r.liveFxToGbp, 6) },
  { key: "marketValueGbp", header: "Mkt Val (GBP)", numeric: true, render: (r) => r.marketValueGbp, csvValue: (r) => fmtFixed(r.marketValueGbp, 2) },
  { key: "weightNavPct", header: "Wt % NAV", numeric: true, render: (r) => r.weightNavPct, csvValue: (r) => fmtFixed(r.weightNavPct, 4) },
  { key: "unrealisedPnlGbp", header: "Unreal. (GBP)", numeric: true, render: (r) => r.unrealisedPnlGbp, csvValue: (r) => fmtFixed(r.unrealisedPnlGbp, 2) },
  { key: "unrealisedPnlPct", header: "Unreal. %", numeric: true, render: (r) => r.unrealisedPnlPct, csvValue: (r) => fmtFixed(r.unrealisedPnlPct, 4) },
  { key: "realisedPnlGbp", header: "Real. (GBP)", numeric: true, render: (r) => r.realisedPnlGbp, csvValue: (r) => fmtFixed(r.realisedPnlGbp, 2) },
  { key: "localReturnPct", header: "Local %", numeric: true, render: (r) => r.localReturnPct, csvValue: (r) => fmtFixed(r.localReturnPct, 4) },
  { key: "fxImpactPct", header: "FX %", numeric: true, render: (r) => r.fxImpactPct, csvValue: (r) => fmtFixed(r.fxImpactPct, 4) },
  { key: "totalGbpReturnPct", header: "Total GBP %", numeric: true, render: (r) => r.totalGbpReturnPct, csvValue: (r) => fmtFixed(r.totalGbpReturnPct, 4) },
];

/** Builds an Excel-safe ASCII CSV of all open equities plus GBP free cash, short proceeds, and foreign FX cash. */
export function buildPortfolioHoldingsCsv(
  valuation: PortfolioValuation,
  orderedEquities?: readonly ValuatedPosition[],
): string {
  const nav = valuation.totalNavGbp;
  const pctNav = (val: number): number => (nav > EPS ? (val / nav) * 100 : 0);

  const equities = orderedEquities ?? valuation.openPositions;
  const rows: HoldingsExportRow[] = equities.map((p) => ({
    type: "EQUITY",
    side: p.side,
    symbol: p.symbol,
    name: p.name,
    exchange: p.exchange,
    currency: p.currency,
    shares: p.quantity,
    avgCostLocal: p.avgCostLocal,
    avgCostGbp: p.avgCostGbp,
    livePriceLocal: p.livePriceLocal,
    liveFxToGbp: p.liveFxToGbp,
    marketValueGbp: p.marketValueGbp,
    weightNavPct: p.weightNavPct,
    unrealisedPnlGbp: p.unrealisedPnlGbp,
    unrealisedPnlPct: p.unrealisedPnlPct,
    realisedPnlGbp: p.realisedPnlGbp,
    localReturnPct: p.localReturnPct,
    fxImpactPct: p.fxImpactPct,
    totalGbpReturnPct: p.totalGbpReturnPct,
  }));

  rows.push({
    type: "CASH",
    side: "CASH",
    symbol: "GBP",
    name: "GBP Free Cash",
    exchange: "CASH",
    currency: "GBP",
    shares: valuation.freeCashGbp,
    avgCostLocal: 1,
    avgCostGbp: 1,
    livePriceLocal: 1,
    liveFxToGbp: 1,
    marketValueGbp: valuation.freeCashGbp,
    weightNavPct: pctNav(valuation.freeCashGbp),
    unrealisedPnlGbp: 0,
    unrealisedPnlPct: 0,
    realisedPnlGbp: 0,
    localReturnPct: 0,
    fxImpactPct: 0,
    totalGbpReturnPct: 0,
  });

  if (valuation.shortProceedsGbp > 0.005) {
    rows.push({
      type: "CASH",
      side: "CASH",
      symbol: "GBP_SHORT_PROCEEDS",
      name: "Short Proceeds (GBP, segregated)",
      exchange: "CASH",
      currency: "GBP",
      shares: valuation.shortProceedsGbp,
      avgCostLocal: 1,
      avgCostGbp: 1,
      livePriceLocal: 1,
      liveFxToGbp: 1,
      marketValueGbp: valuation.shortProceedsGbp,
      weightNavPct: pctNav(valuation.shortProceedsGbp),
      unrealisedPnlGbp: 0,
      unrealisedPnlPct: 0,
      realisedPnlGbp: 0,
      localReturnPct: 0,
      fxImpactPct: 0,
      totalGbpReturnPct: 0,
    });
  }

  for (const c of valuation.cashPositions) {
    rows.push({
      type: "CASH",
      side: "CASH",
      symbol: `CASH:${c.symbol}`,
      name: c.name || `${c.symbol} Cash`,
      exchange: "CASH",
      currency: c.symbol,
      shares: c.quantity,
      avgCostLocal: c.avgCostLocal,
      avgCostGbp: c.avgCostLocal,
      livePriceLocal: 1,
      liveFxToGbp: c.livePriceLocal,
      marketValueGbp: c.marketValueGbp,
      weightNavPct: pctNav(c.marketValueGbp),
      unrealisedPnlGbp: c.unrealisedPnlGbp,
      unrealisedPnlPct: c.fxImpactPct ?? 0,
      realisedPnlGbp: c.realisedPnlGbp,
      localReturnPct: 0,
      fxImpactPct: c.fxImpactPct ?? 0,
      totalGbpReturnPct: c.fxImpactPct ?? 0,
    });
  }

  return buildCsv(HOLDINGS_EXPORT_COLUMNS, rows);
}

interface NavExportRow {
  date: string;
  navGbp: number;
  navIndex: number | null;
  dayReturnPct: number | null;
  cumReturnPct: number | null;
  freeCashGbp: number;
  shortProceedsGbp: number;
  longGbp: number;
  shortGbp: number;
  grossGbp: number;
  netGbp: number;
  benchClose: number | null;
  benchIndex: number | null;
}

function lastCloseAtOrBefore(bars: readonly Bar[], date: string): number | null {
  if (bars.length === 0) return null;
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

/** Builds an Excel-safe ASCII CSV of the full chronological portfolio NAV history and aligned benchmark series. */
export function buildNavHistoryCsv(
  fullCurve: readonly HistoricalCurvePoint[],
  benchBars: readonly Bar[],
  benchmarkSymbol: string,
): string {
  const sym = (benchmarkSymbol || "BENCH").trim().toUpperCase();
  const cleanBench = benchBars
    .filter((b) => Number.isFinite(b.close) && b.close > 0)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));

  const baseNav = fullCurve[0]?.navGbp ?? 0;
  let baseBench: number | null = null;
  let prevNav: number | null = null;

  const rows: NavExportRow[] = fullCurve.map((pt, i) => {
    const navIndex = baseNav > EPS ? (pt.navGbp / baseNav) * 100 : pt.twrIndex;
    const dayReturnPct = i === 0 || prevNav === null || Math.abs(prevNav) <= EPS ? null : ((pt.navGbp / prevNav) - 1) * 100;
    const cumReturnPct = baseNav > EPS ? ((pt.navGbp / baseNav) - 1) * 100 : null;
    prevNav = pt.navGbp;

    const benchClose = lastCloseAtOrBefore(cleanBench, pt.date);
    if (baseBench === null && benchClose !== null && benchClose > 0) {
      baseBench = benchClose;
    }
    const benchIndex = baseBench !== null && benchClose !== null ? (benchClose / baseBench) * 100 : null;

    return {
      date: pt.date,
      navGbp: pt.navGbp,
      navIndex,
      dayReturnPct,
      cumReturnPct,
      freeCashGbp: pt.freeCashGbp,
      shortProceedsGbp: pt.shortProceedsGbp,
      longGbp: pt.longGbp,
      shortGbp: pt.shortGbp,
      grossGbp: pt.grossGbp,
      netGbp: pt.netGbp,
      benchClose,
      benchIndex,
    };
  });

  const columns: Column<NavExportRow>[] = [
    { key: "date", header: "Date", render: (r) => r.date, csvValue: (r) => r.date },
    { key: "navGbp", header: "NAV (GBP)", numeric: true, render: (r) => r.navGbp, csvValue: (r) => fmtFixed(r.navGbp, 2) },
    { key: "navIndex", header: "NAV Index", numeric: true, render: (r) => r.navIndex, csvValue: (r) => fmtFixed(r.navIndex, 4) },
    { key: "dayReturnPct", header: "Day Return %", numeric: true, render: (r) => r.dayReturnPct, csvValue: (r) => fmtFixed(r.dayReturnPct, 4) },
    { key: "cumReturnPct", header: "Cum Return %", numeric: true, render: (r) => r.cumReturnPct, csvValue: (r) => fmtFixed(r.cumReturnPct, 4) },
    { key: "freeCashGbp", header: "Free Cash (GBP)", numeric: true, render: (r) => r.freeCashGbp, csvValue: (r) => fmtFixed(r.freeCashGbp, 2) },
    { key: "shortProceedsGbp", header: "Short Proceeds (GBP)", numeric: true, render: (r) => r.shortProceedsGbp, csvValue: (r) => fmtFixed(r.shortProceedsGbp, 2) },
    { key: "longGbp", header: "Long Exposure (GBP)", numeric: true, render: (r) => r.longGbp, csvValue: (r) => fmtFixed(r.longGbp, 2) },
    { key: "shortGbp", header: "Short Exposure (GBP)", numeric: true, render: (r) => r.shortGbp, csvValue: (r) => fmtFixed(r.shortGbp, 2) },
    { key: "grossGbp", header: "Gross Exposure (GBP)", numeric: true, render: (r) => r.grossGbp, csvValue: (r) => fmtFixed(r.grossGbp, 2) },
    { key: "netGbp", header: "Net Exposure (GBP)", numeric: true, render: (r) => r.netGbp, csvValue: (r) => fmtFixed(r.netGbp, 2) },
    { key: "benchClose", header: `Benchmark (${sym}) Close`, numeric: true, render: (r) => r.benchClose, csvValue: (r) => fmtFixed(r.benchClose, 4) },
    { key: "benchIndex", header: `Benchmark (${sym}) Index`, numeric: true, render: (r) => r.benchIndex, csvValue: (r) => fmtFixed(r.benchIndex, 4) },
  ];

  return buildCsv(columns, rows);
}

function tradeFxToGbp(t: Trade): number | null {
  const ccy = t.currency.toUpperCase();
  if (ccy === "GBP") return 1;
  if (ccy === "GBX") return 0.01;
  if (!t.fxRate) return null;
  const n = Number(t.fxRate);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function signedOffCsv(t: Trade): string {
  if (t.approvedBy) return t.approvedBy;
  if (t.status === "rejected") return t.rejectedBy ? `Rejected (${t.rejectedBy})` : "Rejected";
  if (t.status === "proposed") return "Pending";
  return "";
}

const TRADE_EXPORT_COLUMNS: Column<Trade>[] = [
  { key: "tradeId", header: "Trade ID", render: (t) => t.tradeId, csvValue: (t) => t.tradeId },
  { key: "tradeDate", header: "Trade Date", render: (t) => t.tradeDate, csvValue: (t) => t.tradeDate },
  { key: "settleDate", header: "Settle Date", render: (t) => t.settleDate, csvValue: (t) => t.settleDate ?? "" },
  { key: "symbol", header: "Symbol", render: (t) => t.symbol, csvValue: (t) => t.symbol },
  { key: "exchange", header: "Exchange", render: (t) => t.exchange, csvValue: (t) => t.exchange },
  { key: "name", header: "Name", render: (t) => t.name, csvValue: (t) => t.name },
  { key: "side", header: "Side", render: (t) => t.side, csvValue: (t) => t.side },
  { key: "quantity", header: "Quantity", numeric: true, render: (t) => t.quantity, csvValue: (t) => t.quantity },
  { key: "price", header: "Price", numeric: true, render: (t) => t.price, csvValue: (t) => t.price },
  { key: "currency", header: "Ccy", render: (t) => t.currency, csvValue: (t) => t.currency },
  {
    key: "fxToGbp",
    header: "FX to GBP",
    numeric: true,
    render: (t) => t.fxRate ?? "",
    csvValue: (t) => {
      const ccy = t.currency.toUpperCase();
      if (ccy === "GBP") return "1";
      if (ccy === "GBX") return "0.01";
      return t.fxRate ?? "";
    },
  },
  {
    key: "gbpValue",
    header: "GBP Value",
    numeric: true,
    render: () => "",
    csvValue: (t) => {
      const fx = tradeFxToGbp(t);
      if (fx === null) return "";
      const val = Number(t.quantity) * Number(t.price) * fx;
      return Number.isFinite(val) ? val.toFixed(2) : "";
    },
  },
  { key: "fees", header: "Fees", numeric: true, render: (t) => t.fees, csvValue: (t) => t.fees },
  { key: "settlementCurrency", header: "Settlement Ccy", render: (t) => t.settlementCurrency ?? "", csvValue: (t) => t.settlementCurrency ?? "" },
  { key: "status", header: "Status", render: (t) => t.status, csvValue: (t) => t.status },
  { key: "proposedBy", header: "Proposed By", render: (t) => t.proposedBy ?? t.createdBy, csvValue: (t) => t.proposedBy ?? t.createdBy },
  { key: "signedOffBy", header: "Signed Off By", render: (t) => signedOffCsv(t), csvValue: (t) => signedOffCsv(t) },
  { key: "createdAt", header: "Booked At", render: (t) => t.createdAt, csvValue: (t) => t.createdAt },
  { key: "note", header: "Note", render: (t) => t.note ?? "", csvValue: (t) => t.note ?? "" },
];

/** Builds an Excel-safe ASCII CSV of portfolio trades with GBP value and clean FX headers. */
export function buildTradesCsv(trades: readonly Trade[]): string {
  return buildCsv(TRADE_EXPORT_COLUMNS, [...trades]);
}

/** Fetches every trade in the portfolio via cursor pagination so exports never truncate at 200 rows. */
export async function fetchAllPortfolioTrades(
  portfolioId: string,
  initialTrades?: readonly Trade[],
): Promise<Trade[]> {
  if (initialTrades && initialTrades.length < TRADE_PAGE_SIZE) {
    return [...initialTrades];
  }

  const seen = new Set<string>();
  const out: Trade[] = [];
  let before: string | undefined;

  if (initialTrades && initialTrades.length >= TRADE_PAGE_SIZE) {
    for (const t of initialTrades) {
      if (!seen.has(t.tradeId)) {
        seen.add(t.tradeId);
        out.push(t);
      }
    }
    before = initialTrades[initialTrades.length - 1]?.tradeId;
  }

  for (let page = 0; page < MAX_TRADE_PAGES; page++) {
    const query = new URLSearchParams({ limit: String(TRADE_PAGE_SIZE) });
    if (before) query.set("before", before);
    const batch = await api.get<Trade[]>(
      `/api/portfolio/${encodeURIComponent(portfolioId)}/trades?${query.toString()}`,
    );
    for (const t of batch) {
      if (!seen.has(t.tradeId)) {
        seen.add(t.tradeId);
        out.push(t);
      }
    }
    if (batch.length < TRADE_PAGE_SIZE) break;
    const nextBefore = batch[batch.length - 1]?.tradeId;
    if (!nextBefore || nextBefore === before) break;
    before = nextBefore;
  }

  return out;
}
