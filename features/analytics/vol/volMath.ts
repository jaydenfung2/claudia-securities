import { stdDev } from "@shared/math/linalg";

export interface DailyPoint {
  date: string;
  close: number;
}

export type VolRegime = "contango" | "normal" | "backwardation";

export interface VolRegimeInfo {
  ratio: number;
  regime: VolRegime;
  label: string;
  description: string;
  tone: "up" | "accent" | "down";
}

export interface RealisedVolSnapshot {
  rv20: number | null;
  rv60: number | null;
  rv252: number | null;
}

export interface CboeAtmStats {
  symbol: string;
  spot: number;
  expiry: string;
  dte: number;
  atmStrike: number;
  atmIv: number | null;
  callMid: number | null;
  putMid: number | null;
  straddlePrice: number | null;
  impliedMove: number | null;
  timestamp: string | null;
}

const TRADING_DAYS_PER_YEAR = 252;
const OCC_RE = /^([A-Z0-9._-]+?)(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;

/** Computes consecutive daily log returns ln(P_t / P_{t-1}) from closing prices. */
export function logReturns(closes: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const prev = closes[i - 1];
    const cur = closes[i];
    if (
      typeof prev === "number" &&
      typeof cur === "number" &&
      Number.isFinite(prev) &&
      Number.isFinite(cur) &&
      prev > 0 &&
      cur > 0
    ) {
      out.push(Math.log(cur / prev));
    }
  }
  return out;
}

/**
 * Annualised realised volatility (decimal, e.g. 0.20 for 20%) over the last `window`
 * daily log returns. Returns null when fewer than `window + 1` valid closes exist.
 */
export function realisedVol(
  closes: readonly number[],
  window: number,
  annualisation = TRADING_DAYS_PER_YEAR,
): number | null {
  if (!Number.isInteger(window) || window < 2 || !Number.isFinite(annualisation) || annualisation <= 0) {
    return null;
  }
  const rets = logReturns(closes);
  if (rets.length < window) return null;
  const slice = rets.slice(-window);
  return stdDev(slice, 1) * Math.sqrt(annualisation);
}

/** Computes 20D, 60D, and 252D annualised realised volatility snapshot from daily closes. */
export function realisedVolSnapshot(closes: readonly number[]): RealisedVolSnapshot {
  return {
    rv20: realisedVol(closes, 20),
    rv60: realisedVol(closes, 60),
    rv252: realisedVol(closes, 252),
  };
}

/**
 * Empirical percentile rank of `value` within `series`, in [0, 100].
 * Uses the weak-inequality definition: count(x <= value) / N * 100.
 */
export function percentileRank(series: readonly number[], value: number): number | null {
  if (!Number.isFinite(value)) return null;
  const valid = series.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (valid.length === 0) return null;
  let le = 0;
  for (const v of valid) {
    if (v <= value) le += 1;
  }
  return (le / valid.length) * 100;
}

/**
 * Classifies the VIX / VIX3M term-structure regime:
 *   < 0.90  -> Contango / Calm
 *   0.90–1.00 -> Normal
 *   > 1.00  -> Backwardation / Stress
 */
export function classifyVolRegime(vix: number, vix3m: number): VolRegimeInfo | null {
  if (!Number.isFinite(vix) || !Number.isFinite(vix3m) || vix <= 0 || vix3m <= 0) return null;
  const ratio = vix / vix3m;
  if (ratio < 0.9) {
    return {
      ratio,
      regime: "contango",
      label: "Contango / Calm",
      description: "Front-month vol trades well below 3M vol; calm term structure.",
      tone: "up",
    };
  }
  if (ratio <= 1.0) {
    return {
      ratio,
      regime: "normal",
      label: "Normal",
      description: "Term structure sits near flat-to-mild contango.",
      tone: "accent",
    };
  }
  return {
    ratio,
    regime: "backwardation",
    label: "Backwardation / Stress",
    description: "Spot vol exceeds 3M vol; acute stress or event hedging demand.",
    tone: "down",
  };
}

/**
 * Vol-targeting gross exposure multiplier: min(maxLev, targetVol / currentVol).
 * `targetVol` and `currentVol` must use matching units (both decimals or both %).
 */
export function volTargetMultiplier(
  targetVol: number,
  currentVol: number,
  maxLev = 2.0,
): number | null {
  if (
    !Number.isFinite(targetVol) ||
    !Number.isFinite(currentVol) ||
    !Number.isFinite(maxLev) ||
    targetVol < 0 ||
    currentVol <= 0 ||
    maxLev <= 0
  ) {
    return null;
  }
  return Math.min(maxLev, targetVol / currentVol);
}

/** Implied minus realised volatility spread (VRP) in matching units. */
export function vrpSpread(impliedVol: number | null, realisedVolatility: number | null): number | null {
  if (
    impliedVol === null ||
    realisedVolatility === null ||
    !Number.isFinite(impliedVol) ||
    !Number.isFinite(realisedVolatility)
  ) {
    return null;
  }
  return impliedVol - realisedVolatility;
}

/** ATM straddle implied move as a fraction of spot: straddlePrice / spot. */
export function atmStraddleImpliedMove(straddlePrice: number, spot: number): number | null {
  if (
    !Number.isFinite(straddlePrice) ||
    !Number.isFinite(spot) ||
    straddlePrice < 0 ||
    spot <= 0
  ) {
    return null;
  }
  return straddlePrice / spot;
}

/** Aligns two daily close series on exact common ISO dates, sorted oldest first. */
export function alignSeriesByDate(
  a: readonly DailyPoint[],
  b: readonly DailyPoint[],
): { dates: string[]; a: number[]; b: number[] } {
  const bMap = new Map<string, number>();
  for (const pt of b) {
    if (Number.isFinite(pt.close) && pt.close > 0) bMap.set(pt.date, pt.close);
  }
  const dates: string[] = [];
  const aOut: number[] = [];
  const bOut: number[] = [];
  for (const pt of a) {
    if (!Number.isFinite(pt.close) || pt.close <= 0) continue;
    const bv = bMap.get(pt.date);
    if (bv === undefined) continue;
    dates.push(pt.date);
    aOut.push(pt.close);
    bOut.push(bv);
  }
  return { dates, a: aOut, b: bOut };
}

/** Parses Yahoo Finance v8 chart JSON into sorted daily closing points. */
export function parseYahooSeries(raw: unknown): DailyPoint[] {
  const result = (
    raw as {
      chart?: {
        result?: Array<{
          timestamp?: unknown[];
          indicators?: {
            adjclose?: Array<{ adjclose?: unknown[] }>;
            quote?: Array<{ close?: unknown[] }>;
          };
        }> | null;
      };
    } | null
  )?.chart?.result?.[0];
  if (!result) return [];
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const adjCloses = result.indicators?.adjclose?.[0]?.adjclose;
  const rawCloses = result.indicators?.quote?.[0]?.close;
  const closes = Array.isArray(adjCloses) && adjCloses.length > 0 ? adjCloses : rawCloses;
  if (!Array.isArray(closes) || timestamps.length === 0) return [];

  const byDate = new Map<string, number>();
  const len = Math.min(timestamps.length, closes.length);
  for (let i = 0; i < len; i++) {
    const ts = Number(timestamps[i]);
    const close = Number(closes[i]);
    if (!Number.isFinite(ts) || !Number.isFinite(close) || close <= 0) continue;
    const date = new Date(ts * 1000).toISOString().slice(0, 10);
    byDate.set(date, close);
  }
  return [...byDate.entries()]
    .sort((x, y) => x[0].localeCompare(y[0]))
    .map(([date, close]) => ({ date, close }));
}

const numOrNull = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const n = Number(v.replace(/[$,%\s,]/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

/**
 * Extracts ATM IV and ATM straddle implied move from a Cboe delayed options JSON envelope.
 * Chooses the nearest expiry with DTE >= minDte (falling back to nearest available future expiry).
 */
export function parseCboeAtmStats(
  symbol: string,
  raw: unknown,
  nowMs = Date.now(),
  minDte = 7,
): CboeAtmStats | null {
  const root = (raw as { data?: Record<string, unknown>; timestamp?: string } | null) ?? {};
  const data = root.data;
  if (!data) return null;
  const spot = numOrNull(data["current_price"] ?? data["close"] ?? data["last"]);
  if (spot === null || spot <= 0) return null;
  const rawOptions = Array.isArray(data["options"]) ? (data["options"] as Record<string, unknown>[]) : [];
  if (rawOptions.length === 0) return null;

  interface ParsedLeg {
    root: string;
    expiry: string;
    kind: "call" | "put";
    strike: number;
    mid: number | null;
    iv: number | null;
  }

  const cleanRoot = symbol.trim().toUpperCase().replace(/^_/, "");
  const allLegs: ParsedLeg[] = [];
  for (const row of rawOptions) {
    const occ = String(row["option"] ?? "").trim().toUpperCase();
    const m = OCC_RE.exec(occ);
    if (!m) continue;
    const expiry = `20${m[2]}-${m[3]}-${m[4]}`;
    const kind = m[5] === "C" ? "call" : "put";
    const strike = Number(m[6]) / 1000;
    if (!Number.isFinite(strike) || strike <= 0) continue;
    const bid = numOrNull(row["bid"]) ?? 0;
    const ask = numOrNull(row["ask"]) ?? 0;
    const last = numOrNull(row["last_trade_price"]) ?? 0;
    const midVal = bid > 0 && ask > 0 ? (bid + ask) / 2 : last > 0 ? last : ask > 0 ? ask : bid > 0 ? bid : null;
    const rawIv = numOrNull(row["iv"]);
    const iv = rawIv !== null && rawIv > 0 ? rawIv : null;
    allLegs.push({ root: m[1]!, expiry, kind, strike, mid: midVal, iv });
  }

  if (allLegs.length === 0) return null;
  const stdLegs = allLegs.filter((l) => l.root === cleanRoot);
  const legs = stdLegs.length > 0 ? stdLegs : allLegs;

  const todayIso = new Date(nowMs).toISOString().slice(0, 10);
  const futureExpiries = [...new Set(legs.map((l) => l.expiry))]
    .filter((exp) => exp >= todayIso)
    .sort();
  const candidates = futureExpiries.length > 0 ? futureExpiries : [...new Set(legs.map((l) => l.expiry))].sort();
  if (candidates.length === 0) return null;

  const dteFor = (exp: string) => Math.max(0, Math.round((Date.parse(`${exp}T20:00:00Z`) - nowMs) / 86_400_000));
  const targetExpiry =
    candidates.find((exp) => dteFor(exp) >= minDte) ??
    candidates.find((exp) => dteFor(exp) >= 1) ??
    candidates[0]!;
  const dte = dteFor(targetExpiry);

  const slice = legs.filter((l) => l.expiry === targetExpiry);
  const strikes = [...new Set(slice.map((l) => l.strike))].sort((a, b) => a - b);
  if (strikes.length === 0) return null;

  const atmStrike = strikes.reduce(
    (best, k) => (Math.abs(k - spot) < Math.abs(best - spot) ? k : best),
    strikes[0]!,
  );
  const call = slice.find((l) => l.strike === atmStrike && l.kind === "call") ?? null;
  const put = slice.find((l) => l.strike === atmStrike && l.kind === "put") ?? null;

  const ivs = [call?.iv, put?.iv].filter((v): v is number => v !== null && v !== undefined && v > 0);
  const atmIv = ivs.length > 0 ? ivs.reduce((s, v) => s + v, 0) / ivs.length : null;
  const callMid = call?.mid ?? null;
  const putMid = put?.mid ?? null;
  const straddlePrice =
    callMid !== null && putMid !== null && callMid > 0 && putMid > 0 ? callMid + putMid : null;
  const impliedMove =
    straddlePrice !== null ? atmStraddleImpliedMove(straddlePrice, spot) : null;

  return {
    symbol: cleanRoot,
    spot,
    expiry: targetExpiry,
    dte,
    atmStrike,
    atmIv,
    callMid,
    putMid,
    straddlePrice,
    impliedMove,
    timestamp: typeof root.timestamp === "string" ? root.timestamp : null,
  };
}

/**
 * Computes average absolute 1-day move around historical earnings report dates
 * by matching each report date to the nearest trading day return in `closes`.
 */
export function computeAvgEarningsMove(
  closes: readonly DailyPoint[],
  reportDates: readonly string[],
): { avgAbsMove: number | null; count: number } {
  if (closes.length < 3 || reportDates.length === 0) return { avgAbsMove: null, count: 0 };
  const moves: number[] = [];
  for (const rawDate of reportDates) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) continue;
    // Find first bar on or after the report date, and take max of same-day or next-day absolute return.
    let idx = -1;
    for (let i = 1; i < closes.length; i++) {
      if (closes[i]!.date >= rawDate) {
        idx = i;
        break;
      }
    }
    if (idx < 1) continue;
    const sameDay = Math.abs(closes[idx]!.close / closes[idx - 1]!.close - 1);
    const nextDay =
      idx + 1 < closes.length ? Math.abs(closes[idx + 1]!.close / closes[idx]!.close - 1) : 0;
    const move = Math.max(sameDay, nextDay);
    if (Number.isFinite(move) && move < 1.5) moves.push(move);
  }
  if (moves.length === 0) return { avgAbsMove: null, count: 0 };
  return {
    avgAbsMove: moves.reduce((s, v) => s + v, 0) / moves.length,
    count: moves.length,
  };
}
