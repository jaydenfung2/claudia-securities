import type { FaPeriod, FundamentalsResponse } from "@shared/api";
import type {
  EquityFactorRow,
  FactorWeights,
  RankedEquityRow,
  ScreenField,
  ScreenOp,
  ScreenRule,
} from "./types";

export interface PriceBar {
  date: string;
  close: number;
}

export interface ScreenFieldMeta {
  field: ScreenField;
  label: string;
  group: "Valuation" | "Quality" | "Growth" | "Momentum" | "Size & Risk";
  format: "mult" | "pct" | "billions" | "rsi";
  hint?: string;
}

export const SCREEN_FIELDS: readonly ScreenFieldMeta[] = [
  { field: "pe", label: "P/E", group: "Valuation", format: "mult", hint: "e.g. 25 for 25x" },
  { field: "evSales", label: "EV/Sales", group: "Valuation", format: "mult" },
  { field: "evEbit", label: "EV/EBIT", group: "Valuation", format: "mult" },
  { field: "pb", label: "P/B", group: "Valuation", format: "mult" },
  { field: "fcfYield", label: "FCF Yield", group: "Valuation", format: "pct", hint: "decimal (0.05 = 5%)" },
  { field: "grossMargin", label: "Gross Margin", group: "Quality", format: "pct", hint: "decimal (0.6 = 60%)" },
  { field: "opMargin", label: "Op Margin", group: "Quality", format: "pct" },
  { field: "fcfMargin", label: "FCF Margin", group: "Quality", format: "pct" },
  { field: "roe", label: "ROE", group: "Quality", format: "pct" },
  { field: "netDebtToEbit", label: "Net Debt / EBIT", group: "Quality", format: "mult" },
  { field: "revGrowth", label: "Rev Growth YoY", group: "Growth", format: "pct" },
  { field: "epsGrowth", label: "EPS Growth YoY", group: "Growth", format: "pct" },
  { field: "return1m", label: "1M Return", group: "Momentum", format: "pct" },
  { field: "return3m", label: "3M Return", group: "Momentum", format: "pct" },
  { field: "return6m", label: "6M Return", group: "Momentum", format: "pct" },
  { field: "return1y", label: "1Y Return", group: "Momentum", format: "pct" },
  { field: "pctFrom52wHigh", label: "% From 52W High", group: "Momentum", format: "pct" },
  { field: "rsi14", label: "RSI (14)", group: "Momentum", format: "rsi", hint: "0 to 100" },
  { field: "marketCap", label: "Market Cap", group: "Size & Risk", format: "billions", hint: "raw currency units" },
  { field: "volatility", label: "Volatility (Ann.)", group: "Size & Risk", format: "pct" },
];

export const SCREEN_OP_LABELS: Readonly<Record<ScreenOp, string>> = {
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  between: "between",
};

export const PRESET_UNIVERSES: Readonly<Record<string, readonly string[]>> = {
  "AI & Semis": ["NVDA", "AMD", "AVGO", "QCOM", "INTC", "TXN"],
  "Big Tech": ["AAPL", "MSFT", "GOOGL", "AMZN", "META"],
  "Cloud & SaaS": ["CRM", "NOW", "ADBE", "ORCL", "SNOW"],
  "US Banks": ["JPM", "BAC", "GS", "MS", "C"],
  Pharma: ["LLY", "JNJ", "MRK", "ABBV", "PFE"],
  "All Presets": [
    "NVDA", "AMD", "AVGO", "QCOM", "INTC", "TXN",
    "AAPL", "MSFT", "GOOGL", "AMZN", "META",
    "CRM", "NOW", "ADBE", "ORCL", "SNOW",
    "JPM", "BAC", "GS", "MS", "C",
    "LLY", "JNJ", "MRK", "ABBV", "PFE",
  ],
};

export const DEFAULT_WEIGHTS: FactorWeights = {
  value: 20,
  quality: 25,
  growth: 20,
  momentum: 20,
  lowVol: 15,
};

export const FACTOR_PRESETS: Readonly<Record<string, FactorWeights>> = {
  Balanced: { value: 20, quality: 25, growth: 20, momentum: 20, lowVol: 15 },
  Value: { value: 55, quality: 25, growth: 5, momentum: 5, lowVol: 10 },
  Quality: { value: 15, quality: 55, growth: 15, momentum: 5, lowVol: 10 },
  Growth: { value: 5, quality: 20, growth: 55, momentum: 15, lowVol: 5 },
  Momentum: { value: 5, quality: 10, growth: 15, momentum: 60, lowVol: 10 },
  "Low Vol": { value: 15, quality: 25, growth: 5, momentum: 5, lowVol: 50 },
};

const fin = (v: number | null | undefined): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

const pos = (v: number | null | undefined): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

function sumFlow(periods: readonly FaPeriod[], key: keyof FaPeriod["values"]): number | null {
  const vals = periods.map((p) => p.values[key]);
  if (vals.some((v) => typeof v !== "number" || !Number.isFinite(v))) return null;
  return (vals as number[]).reduce((a, b) => a + b, 0);
}

/** Ensures bars with valid positive closes are ordered oldest-first without unnecessary copying. */
function cleanSortedBars(bars: readonly PriceBar[]): PriceBar[] {
  const valid: PriceBar[] = [];
  let sorted = true;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]!;
    if (!Number.isFinite(b.close) || b.close <= 0) continue;
    const prev = valid.at(-1);
    if (prev && b.date < prev.date) sorted = false;
    valid.push(b);
  }
  if (!sorted) {
    valid.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }
  return valid;
}

/**
 * Evaluates a single numeric rule against a candidate metric value.
 * Null or non-finite values always fail. For `between`, bounds are ordered inclusively.
 */
export function evaluateRule(value: number | null, rule: ScreenRule): boolean {
  if (value === null || !Number.isFinite(value) || !Number.isFinite(rule.value)) return false;
  switch (rule.op) {
    case "gt":
      return value > rule.value;
    case "gte":
      return value >= rule.value;
    case "lt":
      return value < rule.value;
    case "lte":
      return value <= rule.value;
    case "between": {
      const to = rule.valueTo;
      if (to === undefined || to === null || !Number.isFinite(to)) return false;
      const lo = Math.min(rule.value, to);
      const hi = Math.max(rule.value, to);
      return value >= lo && value <= hi;
    }
  }
}

/** Filters rows keeping only those that satisfy every rule (logical AND). */
export function filterEquities(rows: EquityFactorRow[], rules: ScreenRule[]): EquityFactorRow[] {
  if (rules.length === 0) return [...rows];
  return rows.filter((row) => rules.every((rule) => evaluateRule(row[rule.field], rule)));
}

/**
 * Simple return over `lookbackDays` trading bars as a decimal fraction (e.g. 0.12 = +12%).
 * Returns null if fewer than `lookbackDays + 1` valid bars exist.
 */
export function computeReturnPct(bars: { date: string; close: number }[], lookbackDays: number): number | null {
  if (!Number.isFinite(lookbackDays) || lookbackDays <= 0) return null;
  const days = Math.floor(lookbackDays);
  const ordered = cleanSortedBars(bars);
  if (ordered.length < days + 1) return null;
  const latest = ordered[ordered.length - 1]!;
  const prior = ordered[ordered.length - 1 - days]!;
  if (prior.close <= 0) return null;
  return (latest.close - prior.close) / prior.close;
}

/**
 * Distance from the trailing 52-week (252 trading bar) closing high as a decimal fraction.
 * Returns 0 at the high and negative values below it.
 */
export function computePctFrom52wHigh(bars: { date: string; close: number }[]): number | null {
  const ordered = cleanSortedBars(bars);
  if (ordered.length === 0) return null;
  const window = ordered.length > 252 ? ordered.slice(-252) : ordered;
  let high = -Infinity;
  for (const b of window) {
    if (b.close > high) high = b.close;
  }
  const latest = window[window.length - 1]!;
  if (!Number.isFinite(high) || high <= 0) return null;
  return (latest.close - high) / high;
}

/**
 * Wilder's smoothed 14-period RSI (0 to 100).
 * Returns null when fewer than 15 valid bars exist.
 */
export function computeRsi14(bars: { date: string; close: number }[]): number | null {
  const period = 14;
  const ordered = cleanSortedBars(bars);
  if (ordered.length < period + 1) return null;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = ordered[i]!.close - ordered[i - 1]!.close;
    if (diff > 0) gainSum += diff;
    else if (diff < 0) lossSum += -diff;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  for (let i = period + 1; i < ordered.length; i++) {
    const diff = ordered[i]!.close - ordered[i - 1]!.close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgLoss === 0 && avgGain === 0) return 50;
  if (avgLoss === 0) return 100;
  if (avgGain === 0) return 0;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

/** Annualised daily return volatility (decimal fraction). Requires at least 21 valid bars. */
export function computeAnnualizedVolatility(
  bars: readonly PriceBar[],
  lookbackDays = 252,
): number | null {
  const ordered = cleanSortedBars(bars);
  const window = ordered.length > lookbackDays + 1 ? ordered.slice(-(lookbackDays + 1)) : ordered;
  if (window.length < 21) return null;
  const returns: number[] = [];
  for (let i = 1; i < window.length; i++) {
    const prev = window[i - 1]!.close;
    const cur = window[i]!.close;
    if (prev > 0) returns.push((cur - prev) / prev);
  }
  if (returns.length < 20) return null;
  const mu = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance = returns.reduce((a, r) => a + (r - mu) ** 2, 0) / (returns.length - 1);
  return Math.sqrt(variance * 252);
}

export interface EquityMeta {
  symbol: string;
  name: string;
  exchange: string | null;
  listingId: string | null;
  securityId: string | null;
  currency: string | null;
  source: "securities" | "preset" | "custom";
}

/** Combines listing metadata, SEC EDGAR fundamentals, live quote price, and daily bars into one row. */
export function buildEquityFactorRow(
  meta: EquityMeta,
  fa: FundamentalsResponse | null,
  livePrice: number | null,
  bars: readonly PriceBar[],
): EquityFactorRow {
  const orderedBars = cleanSortedBars(bars);
  const lastBarClose = orderedBars.at(-1)?.close ?? null;
  const price = pos(livePrice) ?? pos(lastBarClose);

  const lastAnnual = fa?.annual.at(-1);
  const prevAnnual = fa && fa.annual.length >= 2 ? fa.annual.at(-2) : undefined;
  const lastQ = fa?.quarterly.at(-1);
  const ttmQ = fa && fa.quarterly.length >= 4 ? fa.quarterly.slice(-4) : null;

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
  const shares =
    pos(fa?.sharesOutstanding?.value) ??
    pos(lastQ?.values.dilutedShares) ??
    pos(lastAnnual?.values.dilutedShares);

  const marketCap = price !== null && shares !== null ? price * shares : null;
  const netDebt = debt - cash;
  const ev = marketCap !== null ? marketCap + netDebt : null;

  const prevRev = pos(prevAnnual?.values.revenue);
  const curAnnRev = fin(lastAnnual?.values.revenue);
  const revGrowth = prevRev !== null && curAnnRev !== null ? (curAnnRev - prevRev) / prevRev : null;

  const prevEps = pos(prevAnnual?.values.epsDiluted);
  const curAnnEps = fin(lastAnnual?.values.epsDiluted);
  const epsGrowth = prevEps !== null && curAnnEps !== null ? (curAnnEps - prevEps) / prevEps : null;

  return {
    symbol: meta.symbol,
    name: fa?.entityName || meta.name,
    exchange: meta.exchange,
    listingId: meta.listingId,
    securityId: meta.securityId,
    currency: fa?.currency ?? meta.currency,
    source: meta.source,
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
    roe: netInc !== null && equity !== null ? netInc / equity : null,
    netDebtToEbit: ebit !== null && ebit > 0 ? netDebt / ebit : null,
    revGrowth,
    epsGrowth,
    return1m: computeReturnPct(orderedBars, 21),
    return3m: computeReturnPct(orderedBars, 63),
    return6m: computeReturnPct(orderedBars, 126),
    return1y: computeReturnPct(orderedBars, 252),
    pctFrom52wHigh: computePctFrom52wHigh(orderedBars),
    rsi14: computeRsi14(orderedBars),
    volatility: computeAnnualizedVolatility(orderedBars),
  };
}

interface MetricSpec {
  field: ScreenField;
  /** True when lower raw values should score higher (e.g. P/E, volatility). */
  invert?: boolean;
}

const FACTOR_METRICS: Readonly<Record<keyof FactorWeights, readonly MetricSpec[]>> = {
  value: [
    { field: "pe", invert: true },
    { field: "evSales", invert: true },
    { field: "evEbit", invert: true },
    { field: "pb", invert: true },
    { field: "fcfYield" },
  ],
  quality: [
    { field: "grossMargin" },
    { field: "opMargin" },
    { field: "fcfMargin" },
    { field: "roe" },
    { field: "netDebtToEbit", invert: true },
  ],
  growth: [
    { field: "revGrowth" },
    { field: "epsGrowth" },
  ],
  momentum: [
    { field: "return1m" },
    { field: "return3m" },
    { field: "return6m" },
    { field: "return1y" },
    { field: "pctFrom52wHigh" },
    { field: "rsi14" },
  ],
  lowVol: [
    { field: "volatility", invert: true },
  ],
};

function crossSectionZScores(values: readonly (number | null)[], invert = false): (number | null)[] {
  const clean = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (clean.length === 0) return values.map(() => null);
  const mean = clean.reduce((a, b) => a + b, 0) / clean.length;
  const variance = clean.reduce((a, v) => a + (v - mean) ** 2, 0) / clean.length;
  const sd = Math.sqrt(variance);
  const sign = invert ? -1 : 1;

  return values.map((v) => {
    if (v === null || !Number.isFinite(v)) return null;
    if (clean.length < 2 || sd === 0) return 0;
    const rawZ = ((v - mean) / sd) * sign;
    return Math.max(-3, Math.min(3, rawZ));
  });
}

function meanOfDefined(vals: readonly (number | null)[]): number | null {
  let sum = 0;
  let count = 0;
  for (const v of vals) {
    if (v !== null && Number.isFinite(v)) {
      sum += v;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
}

/** Mid-rank percentile in (0, 100) handling ties symmetrically. */
function computePercentiles(scores: readonly (number | null)[]): (number | null)[] {
  const valid = scores.filter((s): s is number => s !== null && Number.isFinite(s));
  const n = valid.length;
  if (n === 0) return scores.map(() => null);
  return scores.map((s) => {
    if (s === null || !Number.isFinite(s)) return null;
    let less = 0;
    let equal = 0;
    for (const v of valid) {
      if (v < s) less += 1;
      else if (v === s) equal += 1;
    }
    return ((less + 0.5 * equal) / n) * 100;
  });
}

function computeFactorScores(
  rows: readonly EquityFactorRow[],
  specs: readonly MetricSpec[],
): (number | null)[] {
  const columns = specs.map((spec) =>
    crossSectionZScores(
      rows.map((r) => r[spec.field]),
      spec.invert === true,
    ),
  );
  return rows.map((_, rowIdx) => meanOfDefined(columns.map((col) => col[rowIdx] ?? null)));
}

/**
 * Ranks equities cross-sectionally using winsorized z-scores and mid-rank percentiles
 * across Value, Quality, Growth, Momentum, and Low Vol factors.
 */
export function rankByFactors(rows: EquityFactorRow[], weights: FactorWeights): RankedEquityRow[] {
  if (rows.length === 0) return [];

  const valueScores = computeFactorScores(rows, FACTOR_METRICS.value);
  const qualityScores = computeFactorScores(rows, FACTOR_METRICS.quality);
  const growthScores = computeFactorScores(rows, FACTOR_METRICS.growth);
  const momentumScores = computeFactorScores(rows, FACTOR_METRICS.momentum);
  const lowVolScores = computeFactorScores(rows, FACTOR_METRICS.lowVol);

  const wValue = Number.isFinite(weights.value) && weights.value > 0 ? weights.value : 0;
  const wQuality = Number.isFinite(weights.quality) && weights.quality > 0 ? weights.quality : 0;
  const wGrowth = Number.isFinite(weights.growth) && weights.growth > 0 ? weights.growth : 0;
  const wMomentum = Number.isFinite(weights.momentum) && weights.momentum > 0 ? weights.momentum : 0;
  const wLowVol = Number.isFinite(weights.lowVol) && weights.lowVol > 0 ? weights.lowVol : 0;

  const compositeScores = rows.map((_, i) => {
    const pairs: [number | null, number][] = [
      [valueScores[i] ?? null, wValue],
      [qualityScores[i] ?? null, wQuality],
      [growthScores[i] ?? null, wGrowth],
      [momentumScores[i] ?? null, wMomentum],
      [lowVolScores[i] ?? null, wLowVol],
    ];
    let weightedSum = 0;
    let totalWeight = 0;
    for (const [score, w] of pairs) {
      if (score !== null && w > 0) {
        weightedSum += score * w;
        totalWeight += w;
      }
    }
    return totalWeight > 0 ? weightedSum / totalWeight : null;
  });

  const valuePcts = computePercentiles(valueScores);
  const qualityPcts = computePercentiles(qualityScores);
  const growthPcts = computePercentiles(growthScores);
  const momentumPcts = computePercentiles(momentumScores);
  const lowVolPcts = computePercentiles(lowVolScores);
  const compositePcts = computePercentiles(compositeScores);

  const ranked: RankedEquityRow[] = rows.map((row, i) => ({
    ...row,
    rank: 0,
    compositeScore: compositeScores[i] ?? null,
    compositePercentile: compositePcts[i] ?? null,
    valueScore: valueScores[i] ?? null,
    qualityScore: qualityScores[i] ?? null,
    growthScore: growthScores[i] ?? null,
    momentumScore: momentumScores[i] ?? null,
    lowVolScore: lowVolScores[i] ?? null,
    valuePct: valuePcts[i] ?? null,
    qualityPct: qualityPcts[i] ?? null,
    growthPct: growthPcts[i] ?? null,
    momentumPct: momentumPcts[i] ?? null,
    lowVolPct: lowVolPcts[i] ?? null,
  }));

  ranked.sort((a, b) => {
    if (a.compositeScore === null && b.compositeScore === null) return a.symbol.localeCompare(b.symbol);
    if (a.compositeScore === null) return 1;
    if (b.compositeScore === null) return -1;
    if (b.compositeScore !== a.compositeScore) return b.compositeScore - a.compositeScore;
    return a.symbol.localeCompare(b.symbol);
  });

  return ranked.map((row, idx) => ({ ...row, rank: idx + 1 }));
}

export function fmtBillions(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "n/a";
  if (Math.abs(n) >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
  if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(0)}M`;
  return `$${n.toFixed(0)}`;
}

export const fmtMult = (n: number | null): string =>
  n !== null && Number.isFinite(n) ? `${n.toFixed(1)}x` : "n/a";

export const fmtPct = (n: number | null): string =>
  n !== null && Number.isFinite(n) ? `${(n * 100).toFixed(1)}%` : "n/a";

export const fmtScore = (n: number | null): string =>
  n !== null && Number.isFinite(n) ? `${n >= 0 ? "+" : ""}${n.toFixed(2)}` : "n/a";

export const fmtPercentile = (n: number | null): string =>
  n !== null && Number.isFinite(n) ? `${Math.round(n)}` : "n/a";

export const fmtRsi = (n: number | null): string =>
  n !== null && Number.isFinite(n) ? n.toFixed(1) : "n/a";

export function formatFieldValue(field: ScreenField, n: number | null): string {
  const meta = SCREEN_FIELDS.find((m) => m.field === field);
  if (!meta) return n !== null && Number.isFinite(n) ? n.toFixed(2) : "n/a";
  switch (meta.format) {
    case "mult":
      return fmtMult(n);
    case "pct":
      return fmtPct(n);
    case "billions":
      return fmtBillions(n);
    case "rsi":
      return fmtRsi(n);
  }
}

export function describeRule(rule: ScreenRule): string {
  const label = SCREEN_FIELDS.find((m) => m.field === rule.field)?.label ?? rule.field;
  if (rule.op === "between") {
    return `${label} ${rule.value}..${rule.valueTo ?? ""}`;
  }
  return `${label} ${SCREEN_OP_LABELS[rule.op]} ${rule.value}`;
}
