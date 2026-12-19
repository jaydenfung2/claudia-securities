import type { FaPeriod, FundamentalsResponse } from "@shared/api";
import type {
  DcfAssumptions,
  DcfProjectionYear,
  DcfResult,
  FootballFieldBar,
  FootballFieldInputs,
  SensitivityColAxis,
  SensitivityGrid,
  SensitivityRowAxis,
  WaccInputs,
} from "./types";

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const fin = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pos = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

function sumFlow(periods: readonly FaPeriod[], key: keyof FaPeriod["values"]): number | null {
  const vals = periods.map((p) => p.values[key]);
  if (vals.some((v) => typeof v !== "number" || !Number.isFinite(v))) return null;
  return (vals as number[]).reduce((a, b) => a + b, 0);
}

function upsidePct(implied: number | null, currentPrice: number | null | undefined): number | null {
  if (implied === null || !Number.isFinite(implied)) return null;
  const px = pos(currentPrice);
  if (px === null) return null;
  return ((implied - px) / px) * 100;
}

function avgFinite(values: (number | null)[]): number | null {
  const clean = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (clean.length === 0) return null;
  return clean.reduce((a, b) => a + b, 0) / clean.length;
}

/** Projects unlevered free cash flows and computes Gordon Growth & Exit Multiple DCF valuation. */
export function projectDcf(assumptions: DcfAssumptions): DcfResult {
  const years = assumptions.years === 10 ? 10 : 5;
  const g = assumptions.revenueGrowthPct / 100;
  const ebitMargin = assumptions.ebitMarginPct / 100;
  const taxRate = clamp(assumptions.taxRatePct, 0, 60) / 100;
  const daPct = assumptions.daPctOfRev / 100;
  const capexPct = assumptions.capexPctOfRev / 100;
  const nwcPct = assumptions.nwcPctOfRevDelta / 100;
  const wacc = assumptions.waccPct / 100;
  const tg = assumptions.terminalGrowthPct / 100;
  const shares = assumptions.dilutedShares;
  const cash = assumptions.cash;
  const totalDebt = assumptions.totalDebt;

  const projections: DcfProjectionYear[] = [];
  let prevRev = Math.max(0, assumptions.baseRevenue);
  let pvUfcfSum = 0;

  for (let year = 1; year <= years; year++) {
    const revenue = prevRev * (1 + g);
    const ebit = revenue * ebitMargin;
    const nopat = ebit * (1 - taxRate);
    const da = revenue * daPct;
    const ebitda = ebit + da;
    const capex = revenue * capexPct;
    const deltaNwc = (revenue - prevRev) * nwcPct;
    const ufcf = nopat + da - capex - deltaNwc;
    const discountFactor = wacc > -0.99 ? 1 / Math.pow(1 + wacc, year) : 0;
    const pvUfcf = ufcf * discountFactor;
    pvUfcfSum += pvUfcf;
    projections.push({ year, revenue, ebit, nopat, da, ebitda, capex, deltaNwc, ufcf, discountFactor, pvUfcf });
    prevRev = revenue;
  }

  const last = projections[projections.length - 1]!;
  const finalDf = last.discountFactor;

  const gordonValid = wacc > tg && wacc > -0.99;
  const terminalValueGordon = gordonValid ? (last.ufcf * (1 + tg)) / (wacc - tg) : null;
  const pvTerminalGordon = terminalValueGordon !== null ? terminalValueGordon * finalDf : null;
  const evGordon = pvTerminalGordon !== null ? pvUfcfSum + pvTerminalGordon : null;
  const equityValueGordon = evGordon !== null ? evGordon + cash - totalDebt : null;
  const pricePerShareGordon = equityValueGordon !== null && shares > 0 ? equityValueGordon / shares : null;

  const terminalValueExit = last.ebitda * assumptions.exitEvEbitdaMultiple;
  const pvTerminalExit = terminalValueExit * finalDf;
  const evExit = pvUfcfSum + pvTerminalExit;
  const equityValueExit = evExit + cash - totalDebt;
  const pricePerShareExit = shares > 0 ? equityValueExit / shares : null;

  const impliedPrice = avgFinite([pricePerShareGordon, pricePerShareExit]);
  const impliedEv = avgFinite([evGordon, evExit]);
  const impliedEquityValue = avgFinite([equityValueGordon, equityValueExit]);

  const tvPctOfEvGordon = evGordon !== null && evGordon > 0 && pvTerminalGordon !== null ? (pvTerminalGordon / evGordon) * 100 : null;
  const tvPctOfEvExit = evExit > 0 ? (pvTerminalExit / evExit) * 100 : null;

  const impliedExitMultipleFromGordon =
    terminalValueGordon !== null && last.ebitda > 0 ? terminalValueGordon / last.ebitda : null;

  const denomTg = terminalValueExit + last.ufcf;
  const impliedTerminalGrowthFromExit =
    Math.abs(denomTg) > 1e-9 ? ((terminalValueExit * wacc - last.ufcf) / denomTg) * 100 : null;

  return {
    projections,
    pvUfcfSum,
    terminalValueGordon,
    pvTerminalGordon,
    evGordon,
    equityValueGordon,
    pricePerShareGordon,
    upsidePctGordon: upsidePct(pricePerShareGordon, assumptions.currentPrice),
    terminalValueExit,
    pvTerminalExit,
    evExit,
    equityValueExit,
    pricePerShareExit,
    upsidePctExit: upsidePct(pricePerShareExit, assumptions.currentPrice),
    impliedPrice,
    impliedEv,
    impliedEquityValue,
    upsidePct: upsidePct(impliedPrice, assumptions.currentPrice),
    tvPctOfEvGordon,
    tvPctOfEvExit,
    impliedExitMultipleFromGordon,
    impliedTerminalGrowthFromExit,
  };
}

/** Computes weighted average cost of capital (WACC) in percentage points. */
export function computeWacc(inputs: WaccInputs): number {
  const costOfEquity = inputs.riskFreePct + inputs.beta * inputs.erpPct;
  const afterTaxCostOfDebt = inputs.preTaxCostOfDebtPct * (1 - clamp(inputs.taxRatePct, 0, 60) / 100);
  const equity = Math.max(0, Number.isFinite(inputs.marketCap) ? inputs.marketCap : 0);
  const debt = Math.max(0, Number.isFinite(inputs.totalDebt) ? inputs.totalDebt : 0);
  const totalCap = equity + debt;
  if (totalCap <= 0) return costOfEquity;
  return (equity / totalCap) * costOfEquity + (debt / totalCap) * afterTaxCostOfDebt;
}

/** Computes historical beta = Cov(asset, bench) / Var(bench). Returns null when insufficient data. */
export function computeBeta(assetReturns: number[], benchReturns: number[]): number | null {
  const n = Math.min(assetReturns.length, benchReturns.length);
  const pairs: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = assetReturns[i];
    const b = benchReturns[i];
    if (typeof a === "number" && Number.isFinite(a) && typeof b === "number" && Number.isFinite(b)) {
      pairs.push([a, b]);
    }
  }
  if (pairs.length < 2) return null;
  const meanA = pairs.reduce((s, p) => s + p[0], 0) / pairs.length;
  const meanB = pairs.reduce((s, p) => s + p[1], 0) / pairs.length;
  let cov = 0;
  let varB = 0;
  for (const [a, b] of pairs) {
    const da = a - meanA;
    const db = b - meanB;
    cov += da * db;
    varB += db * db;
  }
  if (varB <= 1e-12) return null;
  return cov / varB;
}

/** Converts an ordered array of close prices into simple period returns. */
export function priceSeriesToReturns(closes: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const prev = closes[i - 1]!;
    const cur = closes[i]!;
    if (prev > 0 && Number.isFinite(prev) && Number.isFinite(cur)) {
      out.push((cur - prev) / prev);
    }
  }
  return out;
}

/** Builds a 2-way DCF sensitivity matrix of implied share prices. */
export function sensitivityMatrix(
  base: DcfAssumptions,
  rowAxis: SensitivityRowAxis,
  rowVals: number[],
  colAxis: SensitivityColAxis,
  colVals: number[],
): SensitivityGrid {
  const baseRes = projectDcf(base);
  const basePrice =
    colAxis === "tg"
      ? baseRes.pricePerShareGordon
      : colAxis === "exitMultiple"
        ? baseRes.pricePerShareExit
        : baseRes.impliedPrice;

  const cells: (number | null)[][] = rowVals.map((rv) =>
    colVals.map((cv) => {
      const next: DcfAssumptions = { ...base };
      if (rowAxis === "wacc") next.waccPct = rv;
      else next.revenueGrowthPct = rv;

      if (colAxis === "tg") next.terminalGrowthPct = cv;
      else if (colAxis === "exitMultiple") next.exitEvEbitdaMultiple = cv;
      else next.ebitMarginPct = cv;

      const res = projectDcf(next);
      if (colAxis === "tg") return res.pricePerShareGordon;
      if (colAxis === "exitMultiple") return res.pricePerShareExit;
      return res.impliedPrice;
    }),
  );

  return { rowAxis, colAxis, rowValues: [...rowVals], colValues: [...colVals], cells, basePrice };
}

/** Solves for the revenue growth CAGR (%) that reproduces targetPrice using bisection. */
export function solveReverseDcf(base: DcfAssumptions, targetPrice: number): number | null {
  if (!Number.isFinite(targetPrice) || targetPrice <= 0 || base.dilutedShares <= 0) return null;

  const evalAt = (revGrowthPct: number): number | null => {
    const res = projectDcf({ ...base, revenueGrowthPct: revGrowthPct });
    return res.pricePerShareGordon ?? res.pricePerShareExit;
  };

  let lo = -50;
  let hi = 150;
  const fLo = evalAt(lo);
  const fHi = evalAt(hi);
  if (fLo === null || fHi === null) return null;
  if (targetPrice < Math.min(fLo, fHi) || targetPrice > Math.max(fLo, fHi)) return null;

  const increasing = fHi >= fLo;
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2;
    const fMid = evalAt(mid);
    if (fMid === null) return null;
    if (Math.abs(fMid - targetPrice) < 1e-4) return mid;
    if ((fMid < targetPrice) === increasing) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Computes Bear (25%), Base (50%), and Bull (25%) DCF scenarios plus probability-weighted price. */
export function scenarioSummary(base: DcfAssumptions): {
  bear: DcfResult;
  base: DcfResult;
  bull: DcfResult;
  weightedPrice: number;
} {
  const bearWacc = base.waccPct + 1.5;
  const bearAssumptions: DcfAssumptions = {
    ...base,
    revenueGrowthPct: Math.max(-25, base.revenueGrowthPct - 4),
    ebitMarginPct: Math.max(1, base.ebitMarginPct - 3),
    waccPct: bearWacc,
    terminalGrowthPct: Math.min(bearWacc - 0.5, Math.max(0, base.terminalGrowthPct - 0.5)),
    exitEvEbitdaMultiple: Math.max(1, base.exitEvEbitdaMultiple * 0.8),
  };

  const bullWacc = Math.max(3.0, base.waccPct - 1.0);
  const bullAssumptions: DcfAssumptions = {
    ...base,
    revenueGrowthPct: Math.min(80, base.revenueGrowthPct + 4),
    ebitMarginPct: Math.min(75, base.ebitMarginPct + 3),
    waccPct: bullWacc,
    terminalGrowthPct: Math.min(bullWacc - 0.5, Math.min(4.5, base.terminalGrowthPct + 0.5)),
    exitEvEbitdaMultiple: base.exitEvEbitdaMultiple * 1.2,
  };

  const bear = projectDcf(bearAssumptions);
  const baseRes = projectDcf(base);
  const bull = projectDcf(bullAssumptions);

  const weightedEntries: [number | null, number][] = [
    [bear.impliedPrice, 0.25],
    [baseRes.impliedPrice, 0.5],
    [bull.impliedPrice, 0.25],
  ];
  let sumW = 0;
  let sumV = 0;
  for (const [price, weight] of weightedEntries) {
    if (price !== null && Number.isFinite(price)) {
      sumW += weight;
      sumV += price * weight;
    }
  }
  const weightedPrice = sumW > 0 ? sumV / sumW : 0;
  return { bear, base: baseRes, bull, weightedPrice };
}

/** Builds valuation range bars for a Football Field summary chart. */
export function buildFootballField(inputs: FootballFieldInputs): FootballFieldBar[] {
  const bars: FootballFieldBar[] = [];

  if (pos(inputs.week52Low) !== null && pos(inputs.week52High) !== null && inputs.week52High! >= inputs.week52Low!) {
    const lo = inputs.week52Low!;
    const hi = inputs.week52High!;
    const mid = pos(inputs.currentPrice) ?? (lo + hi) / 2;
    bars.push({
      id: "w52",
      label: "52-Week Range",
      low: lo,
      mid: clamp(mid, lo, hi),
      high: hi,
      tone: "muted",
      note: "Market trading range",
    });
  }

  const gordonVals = [inputs.bear.pricePerShareGordon, inputs.base.pricePerShareGordon, inputs.bull.pricePerShareGordon].filter(
    (v): v is number => v !== null && Number.isFinite(v) && v > 0,
  );
  if (gordonVals.length >= 2) {
    const lo = Math.min(...gordonVals);
    const hi = Math.max(...gordonVals);
    const mid = inputs.base.pricePerShareGordon && inputs.base.pricePerShareGordon > 0 ? inputs.base.pricePerShareGordon : (lo + hi) / 2;
    bars.push({
      id: "dcf-gordon",
      label: "DCF (Gordon Growth)",
      low: lo,
      mid: clamp(mid, lo, hi),
      high: hi,
      tone: "accent",
      note: "Perpetuity growth method",
    });
  }

  const exitVals = [inputs.bear.pricePerShareExit, inputs.base.pricePerShareExit, inputs.bull.pricePerShareExit].filter(
    (v): v is number => v !== null && Number.isFinite(v) && v > 0,
  );
  if (exitVals.length >= 2) {
    const lo = Math.min(...exitVals);
    const hi = Math.max(...exitVals);
    const mid = inputs.base.pricePerShareExit && inputs.base.pricePerShareExit > 0 ? inputs.base.pricePerShareExit : (lo + hi) / 2;
    bars.push({
      id: "dcf-exit",
      label: "DCF (Exit EV/EBITDA)",
      low: lo,
      mid: clamp(mid, lo, hi),
      high: hi,
      tone: "up",
      note: "Terminal multiple method",
    });
  }

  const blendVals = [inputs.bear.impliedPrice, inputs.base.impliedPrice, inputs.bull.impliedPrice].filter(
    (v): v is number => v !== null && Number.isFinite(v) && v > 0,
  );
  if (blendVals.length >= 2) {
    const lo = Math.min(...blendVals);
    const hi = Math.max(...blendVals);
    const mid = inputs.base.impliedPrice && inputs.base.impliedPrice > 0 ? inputs.base.impliedPrice : (lo + hi) / 2;
    bars.push({
      id: "dcf-blend",
      label: "DCF (Bear / Base / Bull)",
      low: lo,
      mid: clamp(mid, lo, hi),
      high: hi,
      tone: "accent",
      note: "50/50 blended scenario range",
    });
  }

  if (pos(inputs.peerImpliedLow) !== null && pos(inputs.peerImpliedHigh) !== null && inputs.peerImpliedHigh! >= inputs.peerImpliedLow!) {
    const lo = inputs.peerImpliedLow!;
    const hi = inputs.peerImpliedHigh!;
    bars.push({
      id: "peers",
      label: inputs.peerLabel ?? "Peer Multiple Implied",
      low: lo,
      mid: (lo + hi) / 2,
      high: hi,
      tone: "down",
      note: "EV/EBITDA comps band",
    });
  }

  return bars;
}

/** Seeds DCF model assumptions from SEC EDGAR FundamentalsResponse and live market inputs. */
export function defaultAssumptionsFromFundamentals(
  fa: FundamentalsResponse | null,
  livePrice: number | null,
  riskFreePct = 4.25,
  beta = 1.1,
): DcfAssumptions {
  const rf = Number.isFinite(riskFreePct) && riskFreePct > 0 ? riskFreePct : 4.25;
  const b = Number.isFinite(beta) && beta > 0 ? clamp(beta, 0.2, 3.0) : 1.1;
  const erpPct = 5.0;
  const taxRatePct = 21.0;

  if (!fa) {
    const baseRevenue = 10_000_000_000;
    const ebitMarginPct = 20;
    const daPctOfRev = 4;
    const waccPct = computeWacc({
      riskFreePct: rf,
      beta: b,
      erpPct,
      preTaxCostOfDebtPct: rf + 1.5,
      taxRatePct,
      marketCap: (livePrice ?? 100) * 100_000_000,
      totalDebt: 2_000_000_000,
    });
    return {
      years: 5,
      revenueGrowthPct: 10,
      ebitMarginPct,
      taxRatePct,
      daPctOfRev,
      capexPctOfRev: 4,
      nwcPctOfRevDelta: 1,
      waccPct: Number(waccPct.toFixed(2)),
      terminalGrowthPct: 2.5,
      exitEvEbitdaMultiple: 14,
      cash: 1_500_000_000,
      totalDebt: 2_000_000_000,
      dilutedShares: 100_000_000,
      baseRevenue,
      baseEbitda: (baseRevenue * (ebitMarginPct + daPctOfRev)) / 100,
      currentPrice: livePrice,
      riskFreePct: Number(rf.toFixed(2)),
      beta: Number(b.toFixed(2)),
      erpPct,
      preTaxCostOfDebtPct: Number((rf + 1.5).toFixed(2)),
    };
  }

  const lastAnnual = fa.annual.at(-1);
  const prevAnnual = fa.annual.length >= 2 ? fa.annual.at(-2) : undefined;
  const lastQ = fa.quarterly.at(-1);
  const ttmQ = fa.quarterly.length >= 4 ? fa.quarterly.slice(-4) : null;

  const baseRevenue = pos((ttmQ ? sumFlow(ttmQ, "revenue") : null) ?? fin(lastAnnual?.values.revenue)) ?? 10_000_000_000;
  const ebit = (ttmQ ? sumFlow(ttmQ, "operatingIncome") : null) ?? fin(lastAnnual?.values.operatingIncome);
  const netIncome = (ttmQ ? sumFlow(ttmQ, "netIncome") : null) ?? fin(lastAnnual?.values.netIncome);
  const ocf = (ttmQ ? sumFlow(ttmQ, "operatingCashFlow") : null) ?? fin(lastAnnual?.values.operatingCashFlow);
  const capexRaw = (ttmQ ? sumFlow(ttmQ, "capex") : null) ?? fin(lastAnnual?.values.capex);

  const bs = lastQ?.values ?? lastAnnual?.values;
  const cash = Math.max(0, fin(bs?.cash) ?? 0);
  const totalDebt = Math.max(0, fin(bs?.longTermDebt) ?? 0);
  const dilutedShares =
    pos(fa.sharesOutstanding?.value) ?? pos(lastQ?.values.dilutedShares) ?? pos(lastAnnual?.values.dilutedShares) ?? 100_000_000;

  const prevRev = pos(prevAnnual?.values.revenue);
  const curAnnRev = pos(lastAnnual?.values.revenue);
  const rawGrowth = prevRev !== null && curAnnRev !== null ? ((curAnnRev - prevRev) / prevRev) * 100 : 10;
  const revenueGrowthPct = Number(clamp(rawGrowth, -10, 40).toFixed(1));

  const rawEbitMargin = ebit !== null ? (ebit / baseRevenue) * 100 : 20;
  const ebitMarginPct = Number(clamp(rawEbitMargin, 2, 65).toFixed(1));

  let daPctOfRev = 4.0;
  if (ocf !== null && netIncome !== null && ocf > netIncome) {
    daPctOfRev = Number(clamp(((ocf - netIncome) / baseRevenue) * 100, 1, 15).toFixed(1));
  }

  const capexPctOfRev =
    capexRaw !== null ? Number(clamp((Math.abs(capexRaw) / baseRevenue) * 100, 0.5, 25).toFixed(1)) : 4.0;

  const marketCap = pos(livePrice) !== null ? livePrice! * dilutedShares : baseRevenue * 3;
  const preTaxCostOfDebtPct = Number((rf + 1.5).toFixed(2));
  const rawWacc = computeWacc({
    riskFreePct: rf,
    beta: b,
    erpPct,
    preTaxCostOfDebtPct,
    taxRatePct,
    marketCap,
    totalDebt,
  });
  const waccPct = Number(clamp(rawWacc, 5, 20).toFixed(2));
  const baseEbitda = (baseRevenue * (ebitMarginPct + daPctOfRev)) / 100;

  return {
    years: 5,
    revenueGrowthPct,
    ebitMarginPct,
    taxRatePct,
    daPctOfRev,
    capexPctOfRev,
    nwcPctOfRevDelta: 1.0,
    waccPct,
    terminalGrowthPct: Math.min(2.5, Number((waccPct - 1.5).toFixed(1))),
    exitEvEbitdaMultiple: 14.0,
    cash,
    totalDebt,
    dilutedShares,
    baseRevenue,
    baseEbitda,
    currentPrice: livePrice,
    riskFreePct: Number(rf.toFixed(2)),
    beta: Number(b.toFixed(2)),
    erpPct,
    preTaxCostOfDebtPct,
  };
}

export function fmtMoneyCompact(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "n/a";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  return `${sign}$${abs.toFixed(0)}`;
}

export function fmtPrice(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "n/a";
  return `$${n.toFixed(2)}`;
}

export function fmtPct1(n: number | null | undefined, signed = false): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "n/a";
  const prefix = signed && n > 0 ? "+" : "";
  return `${prefix}${n.toFixed(1)}%`;
}
