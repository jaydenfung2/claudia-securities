import { computeFactorAttribution, type FactorAttrPeriod } from "@features/analytics/attr/factorAttrMath";
import type { MacroFactorKey, MarketProxy } from "@features/analytics/risk/factorMath";
import type { DailyClosePoint, RiskPositionInput } from "@features/analytics/risk/types";
import type { HoldingPnlRow, PnlDecompositionResult, PnlWindow } from "./pnlMath";

export interface FactorPnlDriverRow {
  key: string;
  label: string;
  shortLabel: string;
  kind: "market" | "industry" | "macro" | "alpha" | "fx" | "cross";
  beta: number | null;
  factorReturnPct: number | null;
  pnlGbp: number;
  contribBps: number | null;
  shareOfTotalPct: number | null;
}

export interface StockFactorPnlRow {
  symbol: string;
  name: string;
  sectorEtf: string;
  weightPct: number;
  marketValueGbp: number;
  marketPnlGbp: number;
  industryPnlGbp: number;
  macroPnlGbp: number;
  alphaPnlGbp: number;
  fxPnlGbp: number;
  crossPnlGbp: number;
  totalPnlGbp: number;
  marketBeta: number | null;
  r2: number | null;
}

export interface FactorPnlResult {
  window: PnlWindow;
  period: FactorAttrPeriod;
  fromDate: string | null;
  toDate: string | null;
  marketProxy: MarketProxy;
  observations: number;
  totalPnlGbp: number;
  localPnlGbp: number;
  fxPnlGbp: number;
  crossPnlGbp: number;
  marketPnlGbp: number;
  industryPnlGbp: number;
  macroPnlGbp: number;
  factorTotalPnlGbp: number;
  alphaPnlGbp: number;
  marketBeta: number | null;
  r2: number | null;
  driverRows: FactorPnlDriverRow[];
  stockRows: StockFactorPnlRow[];
}

function mapPnlWindowToAttrPeriod(windowKey: PnlWindow): FactorAttrPeriod {
  switch (windowKey) {
    case "1D":
    case "1W":
    case "WTD":
      return "1W";
    case "1M":
    case "MTD":
      return "1M";
    case "QTD":
      return "3M";
    case "YTD":
      return "YTD";
    case "1Y":
      return "1Y";
    default:
      return "1M";
  }
}

/**
 * Reconciles orthogonalised factor return attribution into exact GBP P&L drivers:
 *   Market GBP + Industry GBP + Macro GBP + Selection Alpha GBP === Local P&L GBP
 *   Local P&L GBP + FX Translation GBP + Cross GBP === Total Window P&L GBP
 */
export function computeFactorPnl(params: {
  windowKey: PnlWindow;
  decomp: PnlDecompositionResult;
  positionSeries: Record<string, DailyClosePoint[]>;
  factorSeries: Record<string, DailyClosePoint[]>;
  navGbp: number;
  marketProxy?: MarketProxy;
  enabledMacros?: readonly MacroFactorKey[];
  refDateIso?: string;
}): FactorPnlResult {
  const {
    windowKey,
    decomp,
    positionSeries,
    factorSeries,
    navGbp,
    marketProxy = "SPY",
    enabledMacros = ["rates", "usd", "credit"],
  } = params;

  const period = mapPnlWindowToAttrPeriod(windowKey);
  const positions: RiskPositionInput[] = decomp.rows.map((r) => ({
    symbol: r.symbol,
    name: r.name,
    exchange: r.exchange,
    sector: r.sector,
    currency: r.currency,
    quantity: r.quantity,
    marketValueGbp: r.marketValueGbp,
  }));

  const attr = computeFactorAttribution({
    positions,
    positionSeries,
    factorSeries,
    navGbp: navGbp > 0 ? navGbp : decomp.totalMarketValueGbp,
    marketProxy,
    enabledMacros,
    period,
  });

  const localTotal = decomp.localPnlGbp;
  const fxTotal = decomp.fxPnlGbp;
  const crossTotal = decomp.crossPnlGbp;
  const totalPnlGbp = decomp.totalPnlGbp;
  const denomNav = navGbp > 0 ? navGbp : decomp.totalMarketValueGbp;
  const bpsOf = (gbp: number) => (denomNav > 1e-6 ? (gbp / denomNav) * 10_000 : null);
  const shareOf = (gbp: number) => (Math.abs(totalPnlGbp) > 1e-6 ? (gbp / totalPnlGbp) * 100 : null);

  if (attr.periodObs === 0 || attr.factorRows.length === 0) {
    return {
      window: windowKey,
      period,
      fromDate: attr.fromDate,
      toDate: attr.toDate,
      marketProxy,
      observations: 0,
      totalPnlGbp,
      localPnlGbp: localTotal,
      fxPnlGbp: fxTotal,
      crossPnlGbp: crossTotal,
      marketPnlGbp: 0,
      industryPnlGbp: 0,
      macroPnlGbp: 0,
      factorTotalPnlGbp: 0,
      alphaPnlGbp: localTotal,
      marketBeta: null,
      r2: attr.r2,
      driverRows: [],
      stockRows: [],
    };
  }

  // Convert factor return contributions (%) into exact GBP scaled to decomp.localPnlGbp.
  const sumAttrPct = attr.factorRows.reduce((s, r) => s + r.contribPct, 0);
  const useProportional = Math.abs(sumAttrPct) > 1e-6;
  const fallbackTotal = denomNav / 100;

  let marketPnlGbp = 0;
  let industryPnlGbp = 0;
  let macroPnlGbp = 0;
  let alphaPnlGbp = 0;

  const driverRows: FactorPnlDriverRow[] = attr.factorRows.map((row) => {
    const gbp = useProportional
      ? (row.contribPct / sumAttrPct) * localTotal
      : row.contribPct * fallbackTotal;
    if (row.kind === "market") marketPnlGbp += gbp;
    else if (row.kind === "industry") industryPnlGbp += gbp;
    else if (row.kind === "macro") macroPnlGbp += gbp;
    else alphaPnlGbp += gbp;

    return {
      key: row.key,
      label: row.label,
      shortLabel: row.shortLabel,
      kind: row.kind,
      beta: row.beta,
      factorReturnPct: row.factorReturnPct,
      pnlGbp: gbp,
      contribBps: bpsOf(gbp),
      shareOfTotalPct: shareOf(gbp),
    };
  });

  // If proportional scaling was skipped due to near-zero sum, push rounding residual into alpha so exact additivity holds.
  if (!useProportional) {
    const residual = localTotal - (marketPnlGbp + industryPnlGbp + macroPnlGbp + alphaPnlGbp);
    alphaPnlGbp += residual;
    const alphaRow = driverRows.find((d) => d.kind === "alpha");
    if (alphaRow) {
      alphaRow.pnlGbp += residual;
      alphaRow.contribBps = bpsOf(alphaRow.pnlGbp);
      alphaRow.shareOfTotalPct = shareOf(alphaRow.pnlGbp);
    }
  }

  // Append FX translation and Cross term so driverRows sum exactly to Total Window P&L GBP.
  if (Math.abs(fxTotal) > 1e-6) {
    driverRows.push({
      key: "fx",
      label: "FX Translation",
      shortLabel: "FX",
      kind: "fx",
      beta: null,
      factorReturnPct: null,
      pnlGbp: fxTotal,
      contribBps: bpsOf(fxTotal),
      shareOfTotalPct: shareOf(fxTotal),
    });
  }
  if (Math.abs(crossTotal) > 1e-6) {
    driverRows.push({
      key: "cross",
      label: "Cross Term (ΔP × ΔFX)",
      shortLabel: "Cross",
      kind: "cross",
      beta: null,
      factorReturnPct: null,
      pnlGbp: crossTotal,
      contribBps: bpsOf(crossTotal),
      shareOfTotalPct: shareOf(crossTotal),
    });
  }

  const pnlBySym = new Map<string, HoldingPnlRow>();
  for (const r of decomp.rows) pnlBySym.set(r.symbol.toUpperCase(), r);

  const stockRows: StockFactorPnlRow[] = attr.stocks.map((s) => {
    const hr = pnlBySym.get(s.symbol.toUpperCase());
    const localGbp = hr?.localPnlGbp ?? 0;
    const fxGbp = hr?.fxPnlGbp ?? 0;
    const crossGbp = hr?.crossPnlGbp ?? 0;
    const totalGbp = hr?.totalPnlGbp ?? localGbp + fxGbp + crossGbp;
    const retSum = s.marketContribPct + s.industryContribPct + s.macroContribPct + s.alphaPct;
    const canScale = Math.abs(retSum) > 1e-6;
    const mGbp = canScale ? (s.marketContribPct / retSum) * localGbp : 0;
    const iGbp = canScale ? (s.industryContribPct / retSum) * localGbp : 0;
    const macGbp = canScale ? (s.macroContribPct / retSum) * localGbp : 0;
    const aGbp = canScale ? (s.alphaPct / retSum) * localGbp : localGbp;

    return {
      symbol: s.symbol,
      name: s.name,
      sectorEtf: s.sectorEtf,
      weightPct: s.weightPct,
      marketValueGbp: s.marketValueGbp,
      marketPnlGbp: mGbp,
      industryPnlGbp: iGbp,
      macroPnlGbp: macGbp,
      alphaPnlGbp: aGbp,
      fxPnlGbp: fxGbp,
      crossPnlGbp: crossGbp,
      totalPnlGbp: totalGbp,
      marketBeta: s.marketBeta,
      r2: s.r2,
    };
  });

  const marketRow = attr.factorRows.find((r) => r.kind === "market");

  return {
    window: windowKey,
    period,
    fromDate: attr.fromDate,
    toDate: attr.toDate,
    marketProxy,
    observations: attr.periodObs,
    totalPnlGbp,
    localPnlGbp: localTotal,
    fxPnlGbp: fxTotal,
    crossPnlGbp: crossTotal,
    marketPnlGbp,
    industryPnlGbp,
    macroPnlGbp,
    factorTotalPnlGbp: marketPnlGbp + industryPnlGbp + macroPnlGbp,
    alphaPnlGbp,
    marketBeta: marketRow?.beta ?? null,
    r2: attr.r2,
    driverRows,
    stockRows,
  };
}
