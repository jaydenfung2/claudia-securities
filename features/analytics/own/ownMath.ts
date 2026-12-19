import type { FundamentalsResponse } from "@shared/api";
import type { CapAllocSummary, CapAllocYear, InstHolder, ShortInterestRow } from "./types";

const STATUTORY_TAX_RATE = 0.21;

const fin = (v: number | null | undefined): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

const pos = (v: number | null | undefined): number | null => {
  const n = fin(v);
  return n !== null && n > 0 ? n : null;
};

/** Parses Nasdaq formatted numeric strings such as "$1,234.56", "(42%)", "12.3M", or "--". */
export function parseNasdaqNumber(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (trimmed === "") return null;
  const lower = trimmed.toLowerCase();
  if (lower === "--" || lower === "-" || lower === "n/a" || lower === "na" || lower === "unchanged" || lower === "null") {
    return null;
  }

  let negative = false;
  let body = trimmed;
  if (body.startsWith("(") && body.endsWith(")")) {
    negative = true;
    body = body.slice(1, -1).trim();
  }

  body = body.replace(/[$,%\s,]/g, "");
  if (body === "") return null;

  let multiplier = 1;
  const suffixMatch = /([kKmMbBtT])$/.exec(body);
  if (suffixMatch) {
    const ch = suffixMatch[1]!.toUpperCase();
    if (ch === "K") multiplier = 1e3;
    else if (ch === "M") multiplier = 1e6;
    else if (ch === "B") multiplier = 1e9;
    else if (ch === "T") multiplier = 1e12;
    body = body.slice(0, -1);
  }

  const parsed = Number(body);
  if (!Number.isFinite(parsed)) return null;
  const result = parsed * multiplier;
  return negative ? -Math.abs(result) : result;
}

/** Computes top-5/top-10 ownership concentration (%) and aggregate share change across reported holders. */
export function concentrationMetrics(holders: InstHolder[]): {
  top5Pct: number | null;
  top10Pct: number | null;
  netChangeShares: number;
} {
  if (holders.length === 0) {
    return { top5Pct: null, top10Pct: null, netChangeShares: 0 };
  }

  const netChangeShares = holders.reduce((sum, h) => {
    const chg = fin(h.sharesChange);
    return chg !== null ? sum + chg : sum;
  }, 0);

  const ranked = [...holders].sort((a, b) => {
    const aVal = fin(a.marketValue) ?? fin(a.sharesHeld) ?? fin(a.pctOfShares) ?? 0;
    const bVal = fin(b.marketValue) ?? fin(b.sharesHeld) ?? fin(b.pctOfShares) ?? 0;
    return bVal - aVal;
  });

  const sumPct = (slice: InstHolder[]): number | null => {
    let total = 0;
    let found = false;
    for (const h of slice) {
      const pct = fin(h.pctOfShares);
      if (pct !== null) {
        total += pct;
        found = true;
      }
    }
    return found ? total : null;
  };

  return {
    top5Pct: sumPct(ranked.slice(0, 5)),
    top10Pct: sumPct(ranked.slice(0, 10)),
    netChangeShares,
  };
}

/** Computes percentage change between the two most recent valid short-interest observations. */
export function shortInterestChangePct(rowsNewestFirst: ShortInterestRow[]): number | null {
  const valid = rowsNewestFirst.map((r) => fin(r.interest)).filter((v): v is number => v !== null);
  if (valid.length < 2) return null;
  const latest = valid[0]!;
  const prev = valid[1]!;
  if (prev <= 0) return null;
  return ((latest - prev) / prev) * 100;
}

function sumNullable(values: readonly (number | null)[]): number | null {
  let sum = 0;
  let seen = false;
  for (const v of values) {
    if (v !== null && Number.isFinite(v)) {
      sum += v;
      seen = true;
    }
  }
  return seen ? sum : null;
}

function computeIncrementalRoic(years: readonly CapAllocYear[], lag: number): number | null {
  if (years.length <= lag) return null;
  const latest = years[years.length - 1]!;
  const base = years[years.length - 1 - lag]!;
  if (latest.operatingIncome === null || base.operatingIncome === null) return null;
  if (latest.investedCapital === null || base.investedCapital === null) return null;
  const deltaIc = latest.investedCapital - base.investedCapital;
  if (!(deltaIc > 0)) return null;
  const deltaNopat = (latest.operatingIncome - base.operatingIncome) * (1 - STATUTORY_TAX_RATE);
  return deltaNopat / deltaIc;
}

/**
 * Computes multi-year capital allocation and incremental ROIC proxy metrics from SEC EDGAR fundamentals.
 * Standard EDGAR summary periods omit direct R&D, buyback, and SBC cash-flow tags, so those lines remain null
 * unless reported while dividends are estimated from dividendsPerShare * dilutedShares.
 */
export function computeCapAllocFromFundamentals(fa: FundamentalsResponse | null): CapAllocSummary {
  const empty: CapAllocSummary = {
    years: [],
    totalOcf: null,
    totalCapex: null,
    totalFcf: null,
    totalRd: null,
    totalBuybacks: null,
    totalDividends: null,
    totalSbcIssuanceProxy: null,
    netPayoutRatio: null,
    fcfReinvestmentPct: null,
    avgShareChangePct: null,
    incrementalRoic3Y: null,
    incrementalRoic5Y: null,
    hasEstimatedLines: false,
  };
  if (!fa || fa.annual.length === 0) return empty;

  const annual = [...fa.annual].sort((a, b) => a.end.localeCompare(b.end));
  let hasEstimatedLines = false;

  const years: CapAllocYear[] = annual.map((p, idx) => {
    const v = p.values;
    const ocf = fin(v.operatingCashFlow);
    const rawCapex = fin(v.capex);
    const capex = rawCapex !== null ? Math.abs(rawCapex) : null;
    const fcf = ocf !== null && capex !== null ? ocf - capex : null;

    const dilutedShares = pos(v.dilutedShares);
    const dps = fin(v.dividendsPerShare);
    const dividends = dps !== null && dps >= 0 && dilutedShares !== null ? dps * dilutedShares : null;
    if (dividends !== null) hasEstimatedLines = true;

    const prevShares = idx > 0 ? pos(annual[idx - 1]!.values.dilutedShares) : null;
    const sharesChangePct =
      prevShares !== null && dilutedShares !== null ? ((dilutedShares - prevShares) / prevShares) * 100 : null;

    const rd: number | null = null;
    const buybacks: number | null = null;
    const sbcIssuanceProxy: number | null = null;

    const netPayout = dividends;
    const netPayoutRatio = netPayout !== null && fcf !== null && fcf > 0 ? netPayout / fcf : null;
    const fcfReinvestmentPct = capex !== null && ocf !== null && ocf > 0 ? capex / ocf : null;

    const equity = fin(v.equity);
    const debt = fin(v.longTermDebt) ?? 0;
    const cash = fin(v.cash) ?? 0;
    const investedCapital = equity !== null ? equity + debt - cash : null;

    return {
      label: p.label,
      fiscalYear: p.fiscalYear,
      end: p.end,
      revenue: fin(v.revenue),
      operatingIncome: fin(v.operatingIncome),
      netIncome: fin(v.netIncome),
      ocf,
      capex,
      fcf,
      rd,
      buybacks,
      dividends,
      sbcIssuanceProxy,
      equity,
      longTermDebt: fin(v.longTermDebt),
      cash: fin(v.cash),
      dilutedShares,
      sharesChangePct,
      netPayout,
      netPayoutRatio,
      fcfReinvestmentPct,
      investedCapital,
    };
  });

  const totalOcf = sumNullable(years.map((y) => y.ocf));
  const totalCapex = sumNullable(years.map((y) => y.capex));
  const totalFcf = sumNullable(years.map((y) => y.fcf));
  const totalRd = sumNullable(years.map((y) => y.rd));
  const totalBuybacks = sumNullable(years.map((y) => y.buybacks));
  const totalDividends = sumNullable(years.map((y) => y.dividends));
  const totalSbcIssuanceProxy = sumNullable(years.map((y) => y.sbcIssuanceProxy));

  const netPayoutRatio = totalDividends !== null && totalFcf !== null && totalFcf > 0 ? totalDividends / totalFcf : null;
  const fcfReinvestmentPct = totalCapex !== null && totalOcf !== null && totalOcf > 0 ? totalCapex / totalOcf : null;

  const shareDeltas = years.map((y) => y.sharesChangePct).filter((v): v is number => v !== null);
  const avgShareChangePct =
    shareDeltas.length > 0 ? shareDeltas.reduce((a, b) => a + b, 0) / shareDeltas.length : null;

  return {
    years,
    totalOcf,
    totalCapex,
    totalFcf,
    totalRd,
    totalBuybacks,
    totalDividends,
    totalSbcIssuanceProxy,
    netPayoutRatio,
    fcfReinvestmentPct,
    avgShareChangePct,
    incrementalRoic3Y: computeIncrementalRoic(years, 3),
    incrementalRoic5Y: computeIncrementalRoic(years, 5),
    hasEstimatedLines,
  };
}

export function fmtCompactUsd(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "n/a";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

export function fmtShares(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "n/a";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${Math.round(abs).toLocaleString("en-GB")}`;
}

export function fmtSignedShares(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "n/a";
  const prefix = n > 0 ? "+" : "";
  return `${prefix}${fmtShares(n)}`;
}

export function fmtRatioPct(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "n/a";
  return `${(n * 100).toFixed(1)}%`;
}

export function fmtPctPoints(n: number | null, signed = false): string {
  if (n === null || !Number.isFinite(n)) return "n/a";
  const prefix = signed && n > 0 ? "+" : "";
  return `${prefix}${n.toFixed(2)}%`;
}
