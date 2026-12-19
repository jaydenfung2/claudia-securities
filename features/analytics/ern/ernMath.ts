import type { FundamentalsResponse } from "@shared/api";
import type { BeneishResult, PiotroskiBreakdown, PiotroskiSignal, QualityScorecard } from "./types";

export interface BeatStreakResult {
  kind: "beat" | "miss" | "inline" | "none";
  count: number;
}

export interface DriftResult {
  t1: number | null;
  t5: number | null;
  t20: number | null;
}

/** Financial line items accepted by Piotroski and Beneish calculators (superset of FaPeriod["values"]). */
export interface ForensicPeriodInputs {
  revenue?: number | null;
  grossProfit?: number | null;
  operatingIncome?: number | null;
  netIncome?: number | null;
  operatingCashFlow?: number | null;
  capex?: number | null;
  cash?: number | null;
  totalAssets?: number | null;
  totalLiabilities?: number | null;
  equity?: number | null;
  longTermDebt?: number | null;
  dilutedShares?: number | null;
  currentAssets?: number | null;
  currentLiabilities?: number | null;
  receivables?: number | null;
  ppe?: number | null;
  depreciation?: number | null;
  sga?: number | null;
}

export interface AltmanInputs {
  workingCapital: number | null;
  retainedEarnings: number | null;
  ebit: number | null;
  marketCap: number | null;
  totalLiabilities: number | null;
  revenue: number | null;
  totalAssets: number | null;
}

const fin = (v: number | null | undefined): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

const pos = (v: number | null | undefined): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

/** Computes earnings surprise percentage points ((actual - estimate) / |estimate| * 100). */
export function surprisePct(actual: number | null, estimate: number | null): number | null {
  const a = fin(actual);
  const e = fin(estimate);
  if (a === null || e === null || e === 0) return null;
  return ((a - e) / Math.abs(e)) * 100;
}

function classifyQuarter(actual: number | null, estimate: number | null): "beat" | "miss" | "inline" | null {
  const a = fin(actual);
  const e = fin(estimate);
  if (a === null || e === null) return null;
  const diff = a - e;
  if (Math.abs(diff) <= 1e-9) return "inline";
  return diff > 0 ? "beat" : "miss";
}

/** Counts consecutive beat, miss, or inline quarters starting from the newest reported row. */
export function computeBeatStreak(
  rowsNewestFirst: readonly { actual: number | null; estimate: number | null }[],
): BeatStreakResult {
  let kind: "beat" | "miss" | "inline" | null = null;
  let count = 0;

  for (const row of rowsNewestFirst) {
    const k = classifyQuarter(row.actual, row.estimate);
    if (k === null) {
      if (kind === null) continue;
      break;
    }
    if (kind === null) {
      kind = k;
      count = 1;
    } else if (k === kind) {
      count += 1;
    } else {
      break;
    }
  }

  if (kind === null) return { kind: "none", count: 0 };
  return { kind, count };
}

/** Computes T+1, T+5, and T+20 trading-day close-to-close return (%) from an earnings event date. */
export function computePostEarningsDrift(
  eventDate: string,
  bars: readonly { date: string; close: number }[],
): DriftResult {
  const empty: DriftResult = { t1: null, t5: null, t20: null };
  if (!eventDate || bars.length === 0) return empty;

  const sorted = [...bars]
    .filter((b) => typeof b.date === "string" && Number.isFinite(b.close) && b.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  let anchorIdx = -1;
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i]!.date <= eventDate) anchorIdx = i;
    else break;
  }
  if (anchorIdx < 0) return empty;

  const base = sorted[anchorIdx]!.close;
  const ret = (offset: number): number | null => {
    const target = sorted[anchorIdx + offset];
    if (!target) return null;
    return ((target.close - base) / base) * 100;
  };

  return {
    t1: ret(1),
    t5: ret(5),
    t20: ret(20),
  };
}

function fmtSigned(n: number, digits = 2, suffix = ""): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}${suffix}`;
}

/** Computes the 9-signal Piotroski F-Score (0..9) from current and prior period inputs. */
export function computePiotroski(
  curr: ForensicPeriodInputs | null | undefined,
  prev: ForensicPeriodInputs | null | undefined,
): PiotroskiBreakdown {
  const c = curr ?? {};
  const p = prev ?? {};

  const cAssets = pos(c.totalAssets);
  const pAssets = pos(p.totalAssets);
  const cNi = fin(c.netIncome);
  const pNi = fin(p.netIncome);
  const cCfo = fin(c.operatingCashFlow);
  const cDebt = fin(c.longTermDebt);
  const pDebt = fin(p.longTermDebt);
  const cCa = fin(c.currentAssets);
  const cCl = pos(c.currentLiabilities);
  const pCa = fin(p.currentAssets);
  const pCl = pos(p.currentLiabilities);
  const cShares = pos(c.dilutedShares);
  const pShares = pos(p.dilutedShares);
  const cRev = pos(c.revenue);
  const pRev = pos(p.revenue);
  const cGp = fin(c.grossProfit);
  const pGp = fin(p.grossProfit);

  const cRoa = cNi !== null && cAssets !== null ? cNi / cAssets : null;
  const pRoa = pNi !== null && pAssets !== null ? pNi / pAssets : null;
  const cLev = cDebt !== null && cAssets !== null ? cDebt / cAssets : null;
  const pLev = pDebt !== null && pAssets !== null ? pDebt / pAssets : null;
  const cCr = cCa !== null && cCl !== null ? cCa / cCl : null;
  const pCr = pCa !== null && pCl !== null ? pCa / pCl : null;
  const cGm = cGp !== null && cRev !== null ? cGp / cRev : null;
  const pGm = pGp !== null && pRev !== null ? pGp / pRev : null;
  const cAt = cRev !== null && cAssets !== null ? cRev / cAssets : null;
  const pAt = pRev !== null && pAssets !== null ? pRev / pAssets : null;

  const roaPositive = cRoa !== null ? cRoa > 0 : null;
  const cfoPositive = cCfo !== null ? cCfo > 0 : null;
  const dRoaPositive = cRoa !== null && pRoa !== null ? cRoa > pRoa : null;
  const accruals = cCfo !== null && cNi !== null ? cCfo > cNi : null;
  const dLeverageNegative = cLev !== null && pLev !== null ? cLev < pLev : null;
  const dCurrentRatioPositive = cCr !== null && pCr !== null ? cCr > pCr : null;
  const noDilution = cShares !== null && pShares !== null ? cShares <= pShares : null;
  const dGrossMarginPositive = cGm !== null && pGm !== null ? cGm > pGm : null;
  const dAssetTurnoverPositive = cAt !== null && pAt !== null ? cAt > pAt : null;

  const signals: PiotroskiSignal[] = [
    {
      key: "roaPositive",
      label: "ROA > 0",
      passed: roaPositive,
      detail: cRoa !== null ? `${(cRoa * 100).toFixed(2)}%` : "n/a",
    },
    {
      key: "cfoPositive",
      label: "Operating cash flow > 0",
      passed: cfoPositive,
      detail: cCfo !== null ? (cCfo > 0 ? "Positive" : "Non-positive") : "n/a",
    },
    {
      key: "dRoaPositive",
      label: "ΔROA > 0",
      passed: dRoaPositive,
      detail: cRoa !== null && pRoa !== null ? fmtSigned((cRoa - pRoa) * 100, 2, " pp") : "n/a",
    },
    {
      key: "accruals",
      label: "CFO > Net income (accruals)",
      passed: accruals,
      detail: cCfo !== null && cNi !== null ? (cCfo > cNi ? "Cash-backed" : "Accrual-heavy") : "n/a",
    },
    {
      key: "dLeverageNegative",
      label: "ΔLeverage < 0",
      passed: dLeverageNegative,
      detail: cLev !== null && pLev !== null ? fmtSigned((cLev - pLev) * 100, 2, " pp") : "n/a",
    },
    {
      key: "dCurrentRatioPositive",
      label: "ΔCurrent ratio > 0",
      passed: dCurrentRatioPositive,
      detail: cCr !== null && pCr !== null ? fmtSigned(cCr - pCr, 2, "x") : "n/a (not in EDGAR summary)",
    },
    {
      key: "noDilution",
      label: "No share dilution",
      passed: noDilution,
      detail:
        cShares !== null && pShares !== null
          ? fmtSigned(((cShares - pShares) / pShares) * 100, 2, "%")
          : "n/a",
    },
    {
      key: "dGrossMarginPositive",
      label: "ΔGross margin > 0",
      passed: dGrossMarginPositive,
      detail: cGm !== null && pGm !== null ? fmtSigned((cGm - pGm) * 100, 2, " pp") : "n/a",
    },
    {
      key: "dAssetTurnoverPositive",
      label: "ΔAsset turnover > 0",
      passed: dAssetTurnoverPositive,
      detail: cAt !== null && pAt !== null ? fmtSigned(cAt - pAt, 3, "x") : "n/a",
    },
  ];

  const total = signals.reduce((sum, s) => sum + (s.passed === true ? 1 : 0), 0);
  const maxAvailable = signals.reduce((sum, s) => sum + (s.passed !== null ? 1 : 0), 0);

  return {
    total,
    maxAvailable,
    roaPositive,
    cfoPositive,
    dRoaPositive,
    accruals,
    dLeverageNegative,
    dCurrentRatioPositive,
    noDilution,
    dGrossMarginPositive,
    dAssetTurnoverPositive,
    signals,
  };
}

/** Public manufacturing Altman Z-score: 1.2A + 1.4B + 3.3C + 0.6D + 1.0E. */
export function computeAltmanZ(inputs: AltmanInputs): number | null {
  const ta = pos(inputs.totalAssets);
  const tl = pos(inputs.totalLiabilities);
  const wc = fin(inputs.workingCapital);
  const re = fin(inputs.retainedEarnings);
  const ebit = fin(inputs.ebit);
  const mc = fin(inputs.marketCap);
  const rev = fin(inputs.revenue);
  if (ta === null || tl === null || wc === null || re === null || ebit === null || mc === null || rev === null) {
    return null;
  }
  const a = wc / ta;
  const b = re / ta;
  const c = ebit / ta;
  const d = mc / tl;
  const e = rev / ta;
  return 1.2 * a + 1.4 * b + 3.3 * c + 0.6 * d + 1.0 * e;
}

function safeRatio(currNum: number | null, currDen: number | null, prevNum: number | null, prevDen: number | null): number {
  if (currNum === null || currDen === null || prevNum === null || prevDen === null) return 1;
  if (currDen === 0 || prevDen === 0) return 1;
  const c = currNum / currDen;
  const p = prevNum / prevDen;
  if (!Number.isFinite(c) || !Number.isFinite(p) || p === 0) return 1;
  return c / p;
}

/**
 * 8-variable Beneish M-Score. Falls back to neutral index 1.0 (0.0 for TATA) when optional
 * line items are absent. Flagged "elevated" when M-Score > -1.78.
 */
export function computeBeneishM(
  curr: ForensicPeriodInputs | null | undefined,
  prev: ForensicPeriodInputs | null | undefined,
): BeneishResult | null {
  if (!curr || !prev) return null;
  const cRev = pos(curr.revenue);
  const pRev = pos(prev.revenue);
  const cTa = pos(curr.totalAssets);
  const pTa = pos(prev.totalAssets);
  if (cRev === null || pRev === null || cTa === null || pTa === null) return null;

  const dsri = safeRatio(fin(curr.receivables), cRev, fin(prev.receivables), pRev);

  const cGp = fin(curr.grossProfit);
  const pGp = fin(prev.grossProfit);
  const gmi =
    cGp !== null && pGp !== null && cGp !== 0
      ? (pGp / pRev) / (cGp / cRev)
      : 1;

  const cCa = fin(curr.currentAssets);
  const pCa = fin(prev.currentAssets);
  const cPpe = fin(curr.ppe);
  const pPpe = fin(prev.ppe);
  const cAq = cCa !== null && cPpe !== null ? 1 - (cCa + cPpe) / cTa : null;
  const pAq = pCa !== null && pPpe !== null ? 1 - (pCa + pPpe) / pTa : null;
  const aqi = cAq !== null && pAq !== null && pAq !== 0 ? cAq / pAq : 1;

  const sgi = cRev / pRev;

  const cDep = fin(curr.depreciation);
  const pDep = fin(prev.depreciation);
  const cDepRate = cDep !== null && cPpe !== null && cPpe + cDep !== 0 ? cDep / (cPpe + cDep) : null;
  const pDepRate = pDep !== null && pPpe !== null && pPpe + pDep !== 0 ? pDep / (pPpe + pDep) : null;
  const depi = cDepRate !== null && pDepRate !== null && cDepRate !== 0 ? pDepRate / cDepRate : 1;

  const sgai = safeRatio(fin(curr.sga), cRev, fin(prev.sga), pRev);

  const cNi = fin(curr.netIncome);
  const cCfo = fin(curr.operatingCashFlow);
  const tata = cNi !== null && cCfo !== null ? (cNi - cCfo) / cTa : 0;

  const cDebt =
    fin(curr.longTermDebt) !== null || fin(curr.currentLiabilities) !== null
      ? (fin(curr.longTermDebt) ?? 0) + (fin(curr.currentLiabilities) ?? 0)
      : fin(curr.totalLiabilities);
  const pDebt =
    fin(prev.longTermDebt) !== null || fin(prev.currentLiabilities) !== null
      ? (fin(prev.longTermDebt) ?? 0) + (fin(prev.currentLiabilities) ?? 0)
      : fin(prev.totalLiabilities);
  const lvgi = safeRatio(cDebt, cTa, pDebt, pTa);

  const mScore =
    -4.84 +
    0.92 * dsri +
    0.528 * gmi +
    0.404 * aqi +
    0.892 * sgi +
    0.115 * depi -
    0.172 * sgai +
    4.679 * tata -
    0.327 * lvgi;

  if (!Number.isFinite(mScore)) return null;
  return {
    mScore,
    flag: mScore > -1.78 ? "elevated" : "low_risk",
  };
}

/** Builds a complete earnings quality scorecard from SEC EDGAR fundamentals and market cap. */
export function computeQualityScorecard(
  fa: FundamentalsResponse | null,
  marketCap: number | null,
): QualityScorecard {
  const emptyPiotroski = computePiotroski(null, null);
  const empty: QualityScorecard = {
    periodLabel: null,
    prevPeriodLabel: null,
    piotroski: emptyPiotroski,
    altmanZ: null,
    altmanZone: null,
    altmanIsProxy: true,
    beneish: null,
    sloanAccrual: null,
    fcfToNetIncome: null,
    netShareDilutionPct: null,
  };
  if (!fa || fa.annual.length === 0) return empty;

  const currPeriod = fa.annual.at(-1)!;
  const prevPeriod = fa.annual.length >= 2 ? fa.annual.at(-2) : undefined;
  const curr = currPeriod.values;
  const prev = prevPeriod?.values ?? null;

  const piotroski = computePiotroski(curr, prev);

  // EDGAR summary omits workingCapital and retainedEarnings; use cash and book equity as documented proxies.
  const altmanZ = computeAltmanZ({
    workingCapital: fin(curr.cash),
    retainedEarnings: fin(curr.equity),
    ebit: fin(curr.operatingIncome),
    marketCap: pos(marketCap),
    totalLiabilities: pos(curr.totalLiabilities),
    revenue: fin(curr.revenue),
    totalAssets: pos(curr.totalAssets),
  });
  const altmanZone: "safe" | "grey" | "distress" | null =
    altmanZ === null ? null : altmanZ > 2.99 ? "safe" : altmanZ >= 1.81 ? "grey" : "distress";

  const beneish = computeBeneishM(curr, prev);

  const cNi = fin(curr.netIncome);
  const cCfo = fin(curr.operatingCashFlow);
  const cCapex = fin(curr.capex);
  const cTa = pos(curr.totalAssets);
  const pTa = pos(prev?.totalAssets);
  const avgTa = cTa !== null && pTa !== null ? (cTa + pTa) / 2 : cTa;

  const sloanAccrual = cNi !== null && cCfo !== null && avgTa !== null ? (cNi - cCfo) / avgTa : null;
  const fcf = cCfo !== null && cCapex !== null ? cCfo - Math.abs(cCapex) : null;
  const fcfToNetIncome = fcf !== null && cNi !== null && cNi !== 0 ? fcf / cNi : null;

  const cShares = pos(curr.dilutedShares);
  const pShares = pos(prev?.dilutedShares);
  const netShareDilutionPct =
    cShares !== null && pShares !== null ? ((cShares - pShares) / pShares) * 100 : null;

  return {
    periodLabel: currPeriod.label,
    prevPeriodLabel: prevPeriod?.label ?? null,
    piotroski,
    altmanZ,
    altmanZone,
    altmanIsProxy: true,
    beneish,
    sloanAccrual,
    fcfToNetIncome,
    netShareDilutionPct,
  };
}
