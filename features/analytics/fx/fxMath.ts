import type { Bar } from "@shared/api";
import { mean, pearsonCorr, stdDev } from "@shared/math/linalg";
import { CURVE_TENORS, TENOR_YEARS, type SovereignCurveSnapshot } from "./cbRates";

export const G10_CURRENCIES = ["GBP", "EUR", "USD", "JPY", "CHF", "AUD", "CAD", "NZD", "SEK", "NOK"] as const;
export type G10Currency = (typeof G10_CURRENCIES)[number];

export interface FxPairDef {
  pair: string; // e.g. "GBPUSD" or "DX-Y.NYB"
  label: string;
  base: string;
  quote: string;
  isIndex?: boolean;
  region: "G10" | "EM" | "INDEX";
  decimals: number;
}

export const FX_SPOT_UNIVERSE: readonly FxPairDef[] = [
  { pair: "GBPUSD", label: "GBP/USD", base: "GBP", quote: "USD", region: "G10", decimals: 4 },
  { pair: "EURUSD", label: "EUR/USD", base: "EUR", quote: "USD", region: "G10", decimals: 4 },
  { pair: "USDJPY", label: "USD/JPY", base: "USD", quote: "JPY", region: "G10", decimals: 2 },
  { pair: "EURGBP", label: "EUR/GBP", base: "EUR", quote: "GBP", region: "G10", decimals: 4 },
  { pair: "USDCHF", label: "USD/CHF", base: "USD", quote: "CHF", region: "G10", decimals: 4 },
  { pair: "AUDUSD", label: "AUD/USD", base: "AUD", quote: "USD", region: "G10", decimals: 4 },
  { pair: "USDCAD", label: "USD/CAD", base: "USD", quote: "CAD", region: "G10", decimals: 4 },
  { pair: "NZDUSD", label: "NZD/USD", base: "NZD", quote: "USD", region: "G10", decimals: 4 },
  { pair: "USDSEK", label: "USD/SEK", base: "USD", quote: "SEK", region: "G10", decimals: 4 },
  { pair: "USDNOK", label: "USD/NOK", base: "USD", quote: "NOK", region: "G10", decimals: 4 },
  { pair: "USDCNH", label: "USD/CNH", base: "USD", quote: "CNH", region: "EM", decimals: 4 },
  { pair: "USDSGD", label: "USD/SGD", base: "USD", quote: "SGD", region: "EM", decimals: 4 },
  { pair: "DX-Y.NYB", label: "DXY", base: "DXY", quote: "USD", region: "INDEX", isIndex: true, decimals: 2 },
] as const;

export function pairDecimals(pair: string): number {
  const up = pair.toUpperCase();
  if (up === "DX-Y.NYB") return 2;
  if (up.endsWith("JPY")) return 2;
  return 4;
}

export function isJpyPair(pair: string): boolean {
  const up = pair.toUpperCase();
  return up.length === 6 && (up.startsWith("JPY") || up.endsWith("JPY"));
}

/**
 * Computes USD value of 1 unit of currency `ccy` from standard spot quotes.
 * E.g. GBPUSD -> usdPerUnit["GBP"] = spot; USDJPY -> usdPerUnit["JPY"] = 1 / spot.
 */
export function buildUsdPerUnit(spots: Readonly<Record<string, number>>): Record<string, number> {
  const usd: Record<string, number> = { USD: 1 };
  for (const [rawPair, rate] of Object.entries(spots)) {
    const pair = rawPair.toUpperCase();
    if (!Number.isFinite(rate) || rate <= 0 || pair.length !== 6) continue;
    const base = pair.slice(0, 3);
    const quote = pair.slice(3, 6);
    if (quote === "USD") usd[base] = rate;
    else if (base === "USD") usd[quote] = 1 / rate;
  }
  return usd;
}

/**
 * Triangulates a cross-rate matrix where cell [row][col] = units of `col` per 1 unit of `row`.
 * E.g. matrix["GBP"]["USD"] = GBPUSD, matrix["EUR"]["GBP"] = EURGBP.
 */
export function buildCrossMatrix(
  currencies: readonly string[],
  spots: Readonly<Record<string, number>>,
): Record<string, Record<string, number | null>> {
  const usdPerUnit = buildUsdPerUnit(spots);
  const out: Record<string, Record<string, number | null>> = {};
  for (const base of currencies) {
    const row: Record<string, number | null> = {};
    const bUsd = usdPerUnit[base.toUpperCase()];
    for (const quote of currencies) {
      if (base.toUpperCase() === quote.toUpperCase()) {
        row[quote] = 1;
        continue;
      }
      const qUsd = usdPerUnit[quote.toUpperCase()];
      const direct = spots[`${base.toUpperCase()}${quote.toUpperCase()}`];
      const inverse = spots[`${quote.toUpperCase()}${base.toUpperCase()}`];
      if (typeof bUsd === "number" && bUsd > 0 && typeof qUsd === "number" && qUsd > 0) {
        row[quote] = bUsd / qUsd;
      } else if (typeof direct === "number" && direct > 0) {
        row[quote] = direct;
      } else if (typeof inverse === "number" && inverse > 0) {
        row[quote] = 1 / inverse;
      } else {
        row[quote] = null;
      }
    }
    out[base] = row;
  }
  return out;
}

/** Resolves a spot rate for any `base`/`quote` currency pair using direct, inverse, or USD-cross triangulation. */
export function resolvePairSpot(
  base: string,
  quote: string,
  spots: Readonly<Record<string, number>>,
): number | null {
  const b = base.toUpperCase();
  const q = quote.toUpperCase();
  if (b === q) return 1;
  const direct = spots[`${b}${q}`];
  if (typeof direct === "number" && direct > 0) return direct;
  const inv = spots[`${q}${b}`];
  if (typeof inv === "number" && inv > 0) return 1 / inv;
  const usd = buildUsdPerUnit(spots);
  const bu = usd[b];
  const qu = usd[q];
  if (typeof bu === "number" && bu > 0 && typeof qu === "number" && qu > 0) return bu / qu;
  return null;
}

/** Daily log returns from ascending close prices. */
export function logReturns(closes: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const prev = closes[i - 1]!;
    const cur = closes[i]!;
    if (prev > 0 && cur > 0) out.push(Math.log(cur / prev));
  }
  return out;
}

/** Trailing simple return (%) over `back` trading days. */
export function trailingReturnPct(bars: readonly Bar[], backDays: number): number | null {
  if (bars.length < 2) return null;
  const idx = bars.length - 1 - backDays;
  if (idx < 0) return null;
  const last = bars[bars.length - 1]!.close;
  const ref = bars[idx]!.close;
  if (!(ref > 0) || !Number.isFinite(last)) return null;
  return ((last - ref) / ref) * 100;
}

/** Year-to-date return (%) vs the last bar of the prior calendar year (or first bar of current year). */
export function ytdReturnPct(bars: readonly Bar[]): number | null {
  if (bars.length < 2) return null;
  const last = bars[bars.length - 1]!;
  const year = last.date.slice(0, 4);
  let ref: Bar | undefined;
  for (let i = bars.length - 1; i >= 0; i--) {
    if (bars[i]!.date.slice(0, 4) < year) {
      ref = bars[i];
      break;
    }
  }
  if (!ref) ref = bars.find((b) => b.date.slice(0, 4) === year);
  if (!ref || !(ref.close > 0) || ref === last) return null;
  return ((last.close - ref.close) / ref.close) * 100;
}

/** Annualised realised volatility (%) over the trailing `window` daily log returns (sqrt(252)). */
export function realisedVolPct(closes: readonly number[], window: number): number | null {
  const rets = logReturns(closes);
  if (rets.length < Math.min(window, 2) || window < 2) return null;
  if (rets.length < window) return null;
  const slice = rets.slice(-window);
  return stdDev(slice, 1) * Math.sqrt(252) * 100;
}

/** Rolling annualised realised volatility series aligned to bar dates. */
export function rollingVolSeries(bars: readonly Bar[], window: number): { date: string; volPct: number }[] {
  const out: { date: string; volPct: number }[] = [];
  if (bars.length <= window || window < 2) return out;
  const rets: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const p = bars[i - 1]!.close;
    const c = bars[i]!.close;
    rets.push(p > 0 && c > 0 ? Math.log(c / p) : 0);
  }
  for (let i = window - 1; i < rets.length; i++) {
    const slice = rets.slice(i - window + 1, i + 1);
    out.push({ date: bars[i + 1]!.date, volPct: stdDev(slice, 1) * Math.sqrt(252) * 100 });
  }
  return out;
}

/** Simple moving average of the last `period` closes. */
export function latestSma(closes: readonly number[], period: number): number | null {
  if (closes.length < period || period < 1) return null;
  return mean(closes.slice(-period));
}

/** Wilder's RSI(period) over ascending close prices (0..100). */
export function computeRsi(closes: readonly number[], period = 14): number | null {
  if (closes.length < period + 1 || period < 1) return null;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const delta = closes[i]! - closes[i - 1]!;
    if (delta > 0) avgGain += delta;
    else avgLoss -= delta;
  }
  avgGain /= period;
  avgLoss /= period;

  for (let i = period + 1; i < closes.length; i++) {
    const delta = closes[i]! - closes[i - 1]!;
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? -delta : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgLoss <= 1e-18) return avgGain <= 1e-18 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

/** Z-score of the latest close relative to the trailing `window` closes. */
export function computeZScore(closes: readonly number[], window: number): number | null {
  if (closes.length < window || window < 2) return null;
  const slice = closes.slice(-window);
  const m = mean(slice);
  const s = stdDev(slice, 1);
  if (s <= 1e-18) return 0;
  return (slice[slice.length - 1]! - m) / s;
}

export interface PairStats {
  last: number;
  ret1d: number | null;
  ret1w: number | null;
  ret1m: number | null;
  ret3m: number | null;
  retYtd: number | null;
  ret1y: number | null;
  vol20: number | null;
  vol60: number | null;
  vol252: number | null;
  sma20: number | null;
  sma50: number | null;
  sma200: number | null;
  rsi14: number | null;
  z60: number | null;
  z252: number | null;
  high52w: number | null;
  low52w: number | null;
}

export function computePairStats(bars: readonly Bar[]): PairStats | null {
  if (bars.length === 0) return null;
  const closes = bars.map((b) => b.close);
  const last = closes[closes.length - 1]!;
  const trailing252 = bars.slice(-252);
  let high52w = -Infinity;
  let low52w = Infinity;
  for (const b of trailing252) {
    if (b.high > high52w) high52w = b.high;
    if (b.low < low52w) low52w = b.low;
  }
  return {
    last,
    ret1d: trailingReturnPct(bars, 1),
    ret1w: trailingReturnPct(bars, 5),
    ret1m: trailingReturnPct(bars, 21),
    ret3m: trailingReturnPct(bars, 63),
    retYtd: ytdReturnPct(bars),
    ret1y: trailingReturnPct(bars, 252),
    vol20: realisedVolPct(closes, 20),
    vol60: realisedVolPct(closes, 60),
    vol252: realisedVolPct(closes, 252),
    sma20: latestSma(closes, 20),
    sma50: latestSma(closes, 50),
    sma200: latestSma(closes, 200),
    rsi14: computeRsi(closes, 14),
    z60: computeZScore(closes, 60),
    z252: computeZScore(closes, 252),
    high52w: Number.isFinite(high52w) ? high52w : null,
    low52w: Number.isFinite(low52w) ? low52w : null,
  };
}

/**
 * Aligns multiple bar series on their common dates and computes pairwise Pearson
 * correlation of daily log returns over the trailing `maxDays` overlapping dates.
 */
export function alignedReturnCorrelations(
  seriesMap: Readonly<Record<string, readonly Bar[]>>,
  keys: readonly string[],
  maxDays = 126,
): { matrix: number[][]; sampleCount: number } {
  const byKey = keys.map((k) => new Map((seriesMap[k] ?? []).map((b) => [b.date, b.close])));
  if (byKey.length === 0) return { matrix: [], sampleCount: 0 };

  let common = [...byKey[0]!.keys()].sort();
  for (let i = 1; i < byKey.length; i++) {
    const m = byKey[i]!;
    common = common.filter((d) => m.has(d));
  }
  const sliced = common.slice(-(maxDays + 1));
  if (sliced.length < 3) {
    return {
      matrix: keys.map((_, i) => keys.map((__, j) => (i === j ? 1 : Number.NaN))),
      sampleCount: 0,
    };
  }

  const retSeries = byKey.map((m) => {
    const closes = sliced.map((d) => m.get(d)!);
    return logReturns(closes);
  });

  const matrix = keys.map((_, i) =>
    keys.map((__, j) => {
      if (i === j) return 1;
      return pearsonCorr(retSeries[i]!, retSeries[j]!);
    }),
  );
  return { matrix, sampleCount: sliced.length - 1 };
}

// ----------------------------------------------------------------- CIP Forward & Carry

export interface CipForwardInput {
  pair: string;
  spot: number;
  /** Annualised base currency interest rate in percent (e.g. 4.50 for 4.50%). */
  rateBasePct: number;
  /** Annualised quote currency interest rate in percent (e.g. 4.00 for 4.00%). */
  rateQuotePct: number;
  /** Tenor in years (e.g. 1/12, 0.25, 0.5, 1). */
  tenorYears: number;
  tenorLabel: string;
  /** Optional annualised realised volatility (%) for carry-to-vol ratio. */
  realisedVolPct?: number | null;
}

export interface CipForwardResult {
  tenorLabel: string;
  tenorYears: number;
  spot: number;
  forward: number;
  forwardPointsPips: number;
  rateBasePct: number;
  rateQuotePct: number;
  diffBps: number;
  /** Annualised FX carry % from being long base / short quote: (r_base - r_quote). */
  carryAnnPct: number;
  /** Carry / realised volatility ratio (annualised). */
  carryToVol: number | null;
}

/**
 * Covered Interest Rate Parity (CIP) implied forward calculator:
 *   F = S * (1 + r_quote * T) / (1 + r_base * T)
 * Forward points in pips scale by 100 for JPY pairs and 10,000 otherwise.
 */
export function computeCipForward(input: CipForwardInput): CipForwardResult {
  const { pair, spot, rateBasePct, rateQuotePct, tenorYears, tenorLabel, realisedVolPct } = input;
  const rBase = rateBasePct / 100;
  const rQuote = rateQuotePct / 100;
  const forward = spot * ((1 + rQuote * tenorYears) / (1 + rBase * tenorYears));
  const pipScale = isJpyPair(pair) ? 100 : 10_000;
  const forwardPointsPips = (forward - spot) * pipScale;
  const diffBps = Math.round((rateBasePct - rateQuotePct) * 100);
  const carryAnnPct = rateBasePct - rateQuotePct;
  const carryToVol =
    realisedVolPct !== null && realisedVolPct !== undefined && realisedVolPct > 1e-6
      ? carryAnnPct / realisedVolPct
      : null;

  return {
    tenorLabel,
    tenorYears,
    spot,
    forward,
    forwardPointsPips,
    rateBasePct,
    rateQuotePct,
    diffBps,
    carryAnnPct,
    carryToVol,
  };
}

/** Linearly interpolates a yield curve rate (%) at `targetYears` using available tenors. */
export function interpolateCurveRate(curve: SovereignCurveSnapshot | undefined, targetYears: number): number | null {
  if (!curve) return null;
  const points: { years: number; rate: number }[] = [];
  for (const t of CURVE_TENORS) {
    const r = curve.rates[t.label];
    if (typeof r === "number" && Number.isFinite(r)) points.push({ years: t.years, rate: r });
  }
  if (points.length === 0) return curve.policyRate;
  points.sort((a, b) => a.years - b.years);

  const exact = points.find((p) => Math.abs(p.years - targetYears) < 1e-6);
  if (exact) return exact.rate;

  if (targetYears < points[0]!.years) {
    // Anchor short-end to policy rate if available and closer to 0 than the first bond tenor.
    if (curve.policyRate !== null && targetYears > 0) {
      const w = targetYears / points[0]!.years;
      return curve.policyRate + w * (points[0]!.rate - curve.policyRate);
    }
    return points[0]!.rate;
  }

  for (let i = 1; i < points.length; i++) {
    const lo = points[i - 1]!;
    const hi = points[i]!;
    if (targetYears <= hi.years) {
      const w = (targetYears - lo.years) / (hi.years - lo.years);
      return lo.rate + w * (hi.rate - lo.rate);
    }
  }
  return points[points.length - 1]!.rate;
}

/** Returns 2s10s slope in bps, or null when either tenor is absent. */
export function slope2s10sBps(curve: SovereignCurveSnapshot | undefined): number | null {
  const r2 = curve?.rates["2Y"];
  const r10 = curve?.rates["10Y"];
  if (typeof r2 !== "number" || typeof r10 !== "number") return null;
  return Math.round((r10 - r2) * 100);
}

/** Builds aligned date series of rate differential (base - quote, bps) across the two curves' history. */
export function curveSpreadHistory(
  baseCurve: SovereignCurveSnapshot | undefined,
  quoteCurve: SovereignCurveSnapshot | undefined,
  tenor = "10Y",
): { date: string; diffBps: number; baseRate: number; quoteRate: number }[] {
  if (!baseCurve || !quoteCurve) return [];
  const bMap = new Map<string, number>();
  for (const o of baseCurve.history) {
    const v = o.rates[tenor];
    if (typeof v === "number" && Number.isFinite(v)) bMap.set(o.date, v);
  }
  const qMap = new Map<string, number>();
  for (const o of quoteCurve.history) {
    const v = o.rates[tenor];
    if (typeof v === "number" && Number.isFinite(v)) qMap.set(o.date, v);
  }
  const dates = [...new Set([...bMap.keys(), ...qMap.keys()])].sort();
  const out: { date: string; diffBps: number; baseRate: number; quoteRate: number }[] = [];
  let lastB: number | null = null;
  let lastQ: number | null = null;
  for (const d of dates) {
    if (bMap.has(d)) lastB = bMap.get(d)!;
    if (qMap.has(d)) lastQ = qMap.get(d)!;
    if (lastB !== null && lastQ !== null) {
      out.push({ date: d, diffBps: Math.round((lastB - lastQ) * 100), baseRate: lastB, quoteRate: lastQ });
    }
  }
  return out;
}

export function tenorToYears(label: string): number {
  return TENOR_YEARS[label] ?? 1;
}

// ----------------------------------------------------------------- Portfolio Currency Exposure

export interface ExposureLeg {
  currency: string; // GBX normalized to GBP
  kind: "equity" | "cash";
  marketValueGbp: number; // signed (+ long, - short)
}

export interface CurrencyExposureRow {
  currency: string;
  equityGbp: number;
  cashGbp: number;
  netGbp: number;
  grossGbp: number;
  netWeightNavPct: number;
  grossWeightNavPct: number;
  fxToGbp: number | null;
  /** Annualised FX volatility vs GBP (%). Null for GBP base or missing history. */
  annVolPct: number | null;
  /** 1-day 1σ shock (%) = annVol / sqrt(252). */
  sigma1dPct: number | null;
  pnlPlus1PctGbp: number;
  pnlMinus1PctGbp: number;
  pnlPlus1SigmaGbp: number | null;
  pnlMinus1SigmaGbp: number | null;
}

export interface PortfolioExposureSummary {
  rows: CurrencyExposureRow[];
  totalNetGbp: number;
  totalGrossGbp: number;
  foreignNetGbp: number;
  foreignGrossGbp: number;
  foreignNetPctNav: number;
  foreignGrossPctNav: number;
  /** Aggregate GBP P&L if all foreign currencies rally +1% vs GBP simultaneously. */
  allForeignPlus1PctGbp: number;
  allForeignMinus1PctGbp: number;
}

export function normalizeExposureCcy(raw: string): string {
  const up = raw.trim().toUpperCase();
  return up === "GBX" ? "GBP" : up;
}

/**
 * Aggregates signed equity and cash legs by currency (normalising GBX -> GBP) and computes
 * GBP P&L sensitivities for +1%, -1%, and ±1σ (1-day vol) FX shocks.
 */
export function computeCurrencyExposure(
  legs: readonly ExposureLeg[],
  navGbp: number,
  fxToGbpMap: Readonly<Record<string, number>>,
  annVolPctByCcy: Readonly<Record<string, number | null>>,
): PortfolioExposureSummary {
  const agg = new Map<string, { equity: number; cash: number; gross: number }>();
  for (const leg of legs) {
    const ccy = normalizeExposureCcy(leg.currency);
    const cur = agg.get(ccy) ?? { equity: 0, cash: 0, gross: 0 };
    if (leg.kind === "cash") cur.cash += leg.marketValueGbp;
    else cur.equity += leg.marketValueGbp;
    cur.gross += Math.abs(leg.marketValueGbp);
    agg.set(ccy, cur);
  }

  const denom = Math.abs(navGbp) > 1e-6 ? navGbp : 1;
  const rows: CurrencyExposureRow[] = [...agg.entries()].map(([currency, v]) => {
    const netGbp = v.equity + v.cash;
    const isBase = currency === "GBP";
    const annVolPct = isBase ? 0 : (annVolPctByCcy[currency] ?? null);
    const sigma1dPct = isBase ? 0 : annVolPct !== null ? annVolPct / Math.sqrt(252) : null;
    const pnlPlus1PctGbp = isBase ? 0 : netGbp * 0.01;
    const pnlMinus1PctGbp = isBase ? 0 : netGbp * -0.01;
    const pnlPlus1SigmaGbp = isBase ? 0 : sigma1dPct !== null ? netGbp * (sigma1dPct / 100) : null;
    const pnlMinus1SigmaGbp = isBase ? 0 : sigma1dPct !== null ? netGbp * (-sigma1dPct / 100) : null;

    return {
      currency,
      equityGbp: v.equity,
      cashGbp: v.cash,
      netGbp,
      grossGbp: v.gross,
      netWeightNavPct: (netGbp / denom) * 100,
      grossWeightNavPct: (v.gross / denom) * 100,
      fxToGbp: isBase ? 1 : (fxToGbpMap[currency] ?? null),
      annVolPct,
      sigma1dPct,
      pnlPlus1PctGbp,
      pnlMinus1PctGbp,
      pnlPlus1SigmaGbp,
      pnlMinus1SigmaGbp,
    };
  });

  rows.sort((a, b) => Math.abs(b.netGbp) - Math.abs(a.netGbp));

  let totalNetGbp = 0;
  let totalGrossGbp = 0;
  let foreignNetGbp = 0;
  let foreignGrossGbp = 0;
  let allForeignPlus1PctGbp = 0;
  let allForeignMinus1PctGbp = 0;

  for (const r of rows) {
    totalNetGbp += r.netGbp;
    totalGrossGbp += r.grossGbp;
    if (r.currency !== "GBP") {
      foreignNetGbp += r.netGbp;
      foreignGrossGbp += r.grossGbp;
      allForeignPlus1PctGbp += r.pnlPlus1PctGbp;
      allForeignMinus1PctGbp += r.pnlMinus1PctGbp;
    }
  }

  return {
    rows,
    totalNetGbp,
    totalGrossGbp,
    foreignNetGbp,
    foreignGrossGbp,
    foreignNetPctNav: (foreignNetGbp / denom) * 100,
    foreignGrossPctNav: (foreignGrossGbp / denom) * 100,
    allForeignPlus1PctGbp,
    allForeignMinus1PctGbp,
  };
}
