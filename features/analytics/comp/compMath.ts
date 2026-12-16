import type { FaPeriod, FundamentalsResponse } from "@shared/api";

export const PRESET_GROUPS: Readonly<Record<string, readonly string[]>> = {
  "AI & Semis": ["NVDA", "AMD", "AVGO", "QCOM", "INTC", "TXN"],
  "Big Tech": ["AAPL", "MSFT", "GOOGL", "AMZN", "META"],
  "Cloud & SaaS": ["CRM", "NOW", "ADBE", "ORCL", "SNOW"],
  "US Banks": ["JPM", "BAC", "GS", "MS", "C"],
  "Pharma": ["LLY", "JNJ", "MRK", "ABBV", "PFE"],
};

export interface CompMetrics {
  symbol: string;
  name: string;
  price: number | null;
  marketCap: number | null;
  ev: number | null;
  pe: number | null;
  evSales: number | null;
  evEbit: number | null;
  pb: number | null;
  fcfYield: number | null;
  grossMargin: number | null;
  opMargin: number | null;
  fcfMargin: number | null;
  revGrowth: number | null;
  netDebtToEbit: number | null;
}

const pos = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const fin = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function sumFlow(periods: readonly FaPeriod[], key: keyof FaPeriod["values"]): number | null {
  const vals = periods.map((p) => p.values[key]);
  if (vals.some((v) => typeof v !== "number" || !Number.isFinite(v))) return null;
  return (vals as number[]).reduce((a, b) => a + b, 0);
}

/** Computes standardized comps metrics from SEC EDGAR fundamentals + live quote price. */
export function computeCompMetrics(symbol: string, name: string, fa: FundamentalsResponse | null, price: number | null): CompMetrics {
  const empty: CompMetrics = {
    symbol,
    name,
    price,
    marketCap: null,
    ev: null,
    pe: null,
    evSales: null,
    evEbit: null,
    pb: null,
    fcfYield: null,
    grossMargin: null,
    opMargin: null,
    fcfMargin: null,
    revGrowth: null,
    netDebtToEbit: null,
  };
  if (!fa) return empty;
  const lastAnnual = fa.annual.at(-1);
  const prevAnnual = fa.annual.length >= 2 ? fa.annual.at(-2) : undefined;
  const lastQ = fa.quarterly.at(-1);
  const ttmQ = fa.quarterly.length >= 4 ? fa.quarterly.slice(-4) : null;

  const rev = (ttmQ ? sumFlow(ttmQ, "revenue") : null) ?? fin(lastAnnual?.values.revenue);
  const gp = (ttmQ ? sumFlow(ttmQ, "grossProfit") : null) ?? fin(lastAnnual?.values.grossProfit);
  const ebit = (ttmQ ? sumFlow(ttmQ, "operatingIncome") : null) ?? fin(lastAnnual?.values.operatingIncome);
  const netInc = (ttmQ ? sumFlow(ttmQ, "netIncome") : null) ?? fin(lastAnnual?.values.netIncome);
  const ocf = (ttmQ ? sumFlow(ttmQ, "operatingCashFlow") : null) ?? fin(lastAnnual?.values.operatingCashFlow);
  const capex = (ttmQ ? sumFlow(ttmQ, "capex") : null) ?? fin(lastAnnual?.values.capex);
  const fcf = ocf !== null && capex !== null ? ocf - Math.abs(capex) : null;

  const bs = lastQ?.values ?? lastAnnual?.values;
  const cash = fin(bs?.cash) ?? 0;
  const debt = fin(bs?.longTermDebt) ?? 0;
  const equity = pos(bs?.equity);
  const shares = pos(fa.sharesOutstanding?.value) ?? pos(lastQ?.values.dilutedShares) ?? pos(lastAnnual?.values.dilutedShares);

  const marketCap = price !== null && price > 0 && shares !== null ? price * shares : null;
  const netDebt = debt - cash;
  const ev = marketCap !== null ? marketCap + netDebt : null;

  const prevRev = pos(prevAnnual?.values.revenue);
  const curAnnRev = fin(lastAnnual?.values.revenue);
  const revGrowth = prevRev !== null && curAnnRev !== null ? (curAnnRev - prevRev) / prevRev : null;

  return {
    symbol,
    name: fa.entityName || name,
    price,
    marketCap,
    ev,
    pe: marketCap !== null && netInc !== null && netInc > 0 ? marketCap / netInc : null,
    evSales: ev !== null && rev !== null && rev > 0 ? ev / rev : null,
    evEbit: ev !== null && ebit !== null && ebit > 0 ? ev / ebit : null,
    pb: marketCap !== null && equity !== null ? marketCap / equity : null,
    fcfYield: marketCap !== null && fcf !== null ? fcf / marketCap : null,
    grossMargin: rev !== null && rev > 0 && gp !== null ? gp / rev : null,
    opMargin: rev !== null && rev > 0 && ebit !== null ? ebit / rev : null,
    fcfMargin: rev !== null && rev > 0 && fcf !== null ? fcf / rev : null,
    revGrowth,
    netDebtToEbit: ebit !== null && ebit > 0 ? netDebt / ebit : null,
  };
}

export function median(values: readonly (number | null)[]): number | null {
  const clean = values.filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 === 1 ? clean[mid]! : (clean[mid - 1]! + clean[mid]!) / 2;
}

export function mean(values: readonly (number | null)[]): number | null {
  const clean = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (clean.length === 0) return null;
  return clean.reduce((a, b) => a + b, 0) / clean.length;
}

export function fmtBillions(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "n/a";
  if (Math.abs(n) >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
  if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(0)}M`;
  return `$${n.toFixed(0)}`;
}

export const fmtMult = (n: number | null) => (n !== null && Number.isFinite(n) ? `${n.toFixed(1)}x` : "n/a");
export const fmtPct = (n: number | null) => (n !== null && Number.isFinite(n) ? `${(n * 100).toFixed(1)}%` : "n/a");
