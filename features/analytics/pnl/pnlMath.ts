import type { Bar } from "@shared/api";

export const PNL_WINDOWS = ["1D", "1W", "WTD", "1M", "MTD", "QTD", "YTD", "1Y"] as const;
export type PnlWindow = (typeof PNL_WINDOWS)[number];

export function parsePnlWindow(raw: string | undefined | null): PnlWindow {
  const up = (raw ?? "").trim().toUpperCase();
  if ((PNL_WINDOWS as readonly string[]).includes(up)) return up as PnlWindow;
  return "1D";
}

function parseIsoDay(iso: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) throw new RangeError(`Invalid YYYY-MM-DD date: ${iso}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function toIsoDay(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Returns the inclusive start calendar date (YYYY-MM-DD) for a P&L window.
 * For 1W/WTD/1M/MTD/QTD/YTD/1Y, baseline close is the last bar strictly before this date.
 * For 1D, returns the prior weekday (business day).
 */
export function windowStartDate(window: PnlWindow, refDateIso: string): string {
  const d = parseIsoDay(refDateIso);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const day = d.getUTCDate();
  const dow = d.getUTCDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat

  switch (window) {
    case "1D": {
      const back = dow === 0 ? 2 : dow === 1 ? 3 : dow === 6 ? 1 : 1;
      d.setUTCDate(day - back);
      return toIsoDay(d);
    }
    case "1W": {
      d.setUTCDate(day - 7);
      return toIsoDay(d);
    }
    case "WTD": {
      // ISO week starts Monday.
      const offset = dow === 0 ? 6 : dow - 1;
      d.setUTCDate(day - offset);
      return toIsoDay(d);
    }
    case "1M": {
      const targetYear = m === 0 ? y - 1 : y;
      const targetMonth = m === 0 ? 11 : m - 1;
      const maxDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
      return toIsoDay(new Date(Date.UTC(targetYear, targetMonth, Math.min(day, maxDay))));
    }
    case "MTD":
      return `${y}-${String(m + 1).padStart(2, "0")}-01`;
    case "QTD": {
      const qMonth = Math.floor(m / 3) * 3;
      return `${y}-${String(qMonth + 1).padStart(2, "0")}-01`;
    }
    case "YTD":
      return `${y}-01-01`;
    case "1Y": {
      const targetYear = y - 1;
      const maxDay = new Date(Date.UTC(targetYear, m + 1, 0)).getUTCDate();
      return toIsoDay(new Date(Date.UTC(targetYear, m, Math.min(day, maxDay))));
    }
  }
}

export interface BaselineBarsResult {
  startBar: Bar | null;
  endBar: Bar | null;
  startDate: string | null;
  truncated: boolean;
}

/** Picks baseline and end daily bars for a P&L window (bars may be unsorted). */
export function resolveBaselineBar(
  bars: readonly Bar[],
  window: PnlWindow,
  refDateIso: string,
): BaselineBarsResult {
  const clean = bars
    .filter((b) => Number.isFinite(b.close) && b.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (clean.length === 0) return { startBar: null, endBar: null, startDate: null, truncated: false };

  let endIdx = -1;
  for (let i = clean.length - 1; i >= 0; i--) {
    if (clean[i]!.date <= refDateIso) {
      endIdx = i;
      break;
    }
  }
  if (endIdx < 0) endIdx = clean.length - 1;
  const endBar = clean[endIdx]!;

  if (window === "1D") {
    const startBar = endIdx >= 1 ? clean[endIdx - 1]! : null;
    return { startBar, endBar, startDate: startBar?.date ?? null, truncated: false };
  }

  const bound = windowStartDate(window, endBar.date);
  let startBar: Bar | null = null;
  for (let i = endIdx - 1; i >= 0; i--) {
    if (clean[i]!.date < bound) {
      startBar = clean[i]!;
      break;
    }
  }
  if (startBar) {
    return { startBar, endBar, startDate: startBar.date, truncated: false };
  }
  if (endIdx >= 1) {
    return { startBar: clean[0]!, endBar, startDate: clean[0]!.date, truncated: true };
  }
  return { startBar: null, endBar, startDate: null, truncated: false };
}

/** Returns GBP per 1 unit of currency for fixed GBP/GBX, or null if live FX is needed. */
export function fixedFxToGbp(currency: string): number | null {
  const ccy = currency.trim().toUpperCase();
  if (ccy === "GBP") return 1;
  if (ccy === "GBX") return 0.01;
  return null;
}

/** Converts an FX pair value (e.g. FX:GBPUSD = USD per 1 GBP) into GBP per 1 foreign unit. */
export function gbpPerUnitFromPair(pair: string, quote: number): number | null {
  if (!Number.isFinite(quote) || quote <= 0) return null;
  const clean = pair.trim().toUpperCase().replace(/^FX:/, "");
  if (clean.length !== 6) return null;
  const base = clean.slice(0, 3);
  const term = clean.slice(3, 6);
  if (term === "GBP") return quote;
  if (base === "GBP") return 1 / quote;
  return null;
}

export interface ExactDecomp {
  startValueGbp: number;
  endValueGbp: number;
  localPnlGbp: number;
  fxPnlGbp: number;
  crossPnlGbp: number;
  totalPnlGbp: number;
  localReturnPct: number | null;
  fxReturnPct: number | null;
  totalReturnPct: number | null;
}

/**
 * Exact algebraic GBP P&L decomposition:
 *   q * (P1*FX1 - P0*FX0) = q*(P1 - P0)*FX0 + q*P0*(FX1 - FX0) + q*(P1 - P0)*(FX1 - FX0)
 * Handles long (q > 0) and short (q < 0) positions and GBX (FX = 0.01).
 */
export function decomposeHoldingPnl(
  quantity: number,
  p0: number,
  p1: number,
  fx0ToGbp: number,
  fx1ToGbp: number,
): ExactDecomp {
  const startValueGbp = quantity * p0 * fx0ToGbp;
  const endValueGbp = quantity * p1 * fx1ToGbp;
  const dP = p1 - p0;
  const dFx = fx1ToGbp - fx0ToGbp;
  const localPnlGbp = quantity * dP * fx0ToGbp;
  const fxPnlGbp = quantity * p0 * dFx;
  const crossPnlGbp = quantity * dP * dFx;
  const totalPnlGbp = localPnlGbp + fxPnlGbp + crossPnlGbp;

  const localReturnPct = p0 > 0 ? (dP / p0) * 100 : null;
  const fxReturnPct = fx0ToGbp > 0 ? (dFx / fx0ToGbp) * 100 : null;
  const totalReturnPct = p0 * fx0ToGbp > 0 ? ((p1 * fx1ToGbp - p0 * fx0ToGbp) / (p0 * fx0ToGbp)) * 100 : null;

  return {
    startValueGbp,
    endValueGbp,
    localPnlGbp,
    fxPnlGbp,
    crossPnlGbp,
    totalPnlGbp,
    localReturnPct,
    fxReturnPct,
    totalReturnPct,
  };
}

export interface HoldingPnlInput {
  securityId: string;
  symbol: string;
  exchange: string;
  listingId: string;
  name: string;
  assetClass: string;
  currency: string;
  quantity: number;
  p0: number;
  p1: number;
  fx0ToGbp: number;
  fx1ToGbp: number;
  sector?: string | null;
  realisedGbp?: number;
  unrealisedAvcoGbp?: number;
  priceSource?: string | null;
  stale?: boolean;
  truncated?: boolean;
}

export interface HoldingPnlRow {
  securityId: string;
  symbol: string;
  exchange: string;
  listingId: string;
  name: string;
  assetClass: string;
  sector: string;
  currency: string;
  side: "LONG" | "SHORT";
  quantity: number;
  p0: number;
  p1: number;
  fx0ToGbp: number;
  fx1ToGbp: number;
  startValueGbp: number;
  marketValueGbp: number;
  localPnlGbp: number;
  fxPnlGbp: number;
  crossPnlGbp: number;
  totalPnlGbp: number;
  localReturnPct: number | null;
  fxReturnPct: number | null;
  totalReturnPct: number | null;
  realisedGbp: number;
  unrealisedAvcoGbp: number;
  priceSource: string | null;
  stale: boolean;
  truncated: boolean;
}

export interface PnlBucketTotals {
  count: number;
  marketValueGbp: number;
  localPnlGbp: number;
  fxPnlGbp: number;
  crossPnlGbp: number;
  totalPnlGbp: number;
}

export interface CurrencyPnlRow extends PnlBucketTotals {
  currency: string;
  longPnlGbp: number;
  shortPnlGbp: number;
  symbols: string[];
}

export interface SectorPnlRow extends PnlBucketTotals {
  sector: string;
  longPnlGbp: number;
  shortPnlGbp: number;
  symbols: string[];
}

export interface PnlDecompositionResult {
  rows: HoldingPnlRow[];
  totalPnlGbp: number;
  localPnlGbp: number;
  fxPnlGbp: number;
  crossPnlGbp: number;
  residualGbp: number;
  totalMarketValueGbp: number;
  long: PnlBucketTotals;
  short: PnlBucketTotals;
  realisedGbp: number;
  unrealisedGbp: number;
  topContributors: HoldingPnlRow[];
  bottomContributors: HoldingPnlRow[];
  byCurrency: CurrencyPnlRow[];
  bySector: SectorPnlRow[];
}

function emptyBucket(): PnlBucketTotals {
  return { count: 0, marketValueGbp: 0, localPnlGbp: 0, fxPnlGbp: 0, crossPnlGbp: 0, totalPnlGbp: 0 };
}

function addToBucket(b: PnlBucketTotals, r: HoldingPnlRow): void {
  b.count += 1;
  b.marketValueGbp += r.marketValueGbp;
  b.localPnlGbp += r.localPnlGbp;
  b.fxPnlGbp += r.fxPnlGbp;
  b.crossPnlGbp += r.crossPnlGbp;
  b.totalPnlGbp += r.totalPnlGbp;
}

export function resolveSectorLabel(sector: string | null | undefined, assetClass: string | null | undefined): string {
  const s = (sector ?? "").trim();
  if (s) return s;
  const ac = (assetClass ?? "").trim();
  if (ac) return ac;
  return "Other";
}

export function aggregateByCurrency(rows: readonly HoldingPnlRow[]): CurrencyPnlRow[] {
  const map = new Map<string, CurrencyPnlRow>();
  for (const r of rows) {
    const key = r.currency.trim().toUpperCase();
    let agg = map.get(key);
    if (!agg) {
      agg = { currency: key, ...emptyBucket(), longPnlGbp: 0, shortPnlGbp: 0, symbols: [] };
      map.set(key, agg);
    }
    addToBucket(agg, r);
    if (r.side === "LONG") agg.longPnlGbp += r.totalPnlGbp;
    else agg.shortPnlGbp += r.totalPnlGbp;
    if (!agg.symbols.includes(r.symbol)) agg.symbols.push(r.symbol);
  }
  return [...map.values()].sort((a, b) => Math.abs(b.totalPnlGbp) - Math.abs(a.totalPnlGbp) || a.currency.localeCompare(b.currency));
}

export function aggregateBySector(
  rows: readonly HoldingPnlRow[],
  sectorsBySymbol?: Readonly<Record<string, string | null | undefined>>,
): SectorPnlRow[] {
  const map = new Map<string, SectorPnlRow>();
  for (const r of rows) {
    const rawSector = sectorsBySymbol?.[r.symbol.toUpperCase()] ?? r.sector;
    const key = resolveSectorLabel(rawSector, r.assetClass);
    let agg = map.get(key);
    if (!agg) {
      agg = { sector: key, ...emptyBucket(), longPnlGbp: 0, shortPnlGbp: 0, symbols: [] };
      map.set(key, agg);
    }
    addToBucket(agg, r);
    if (r.side === "LONG") agg.longPnlGbp += r.totalPnlGbp;
    else agg.shortPnlGbp += r.totalPnlGbp;
    if (!agg.symbols.includes(r.symbol)) agg.symbols.push(r.symbol);
  }
  return [...map.values()].sort((a, b) => b.totalPnlGbp - a.totalPnlGbp || a.sector.localeCompare(b.sector));
}

export function aggregateLongShort(rows: readonly HoldingPnlRow[]): { long: PnlBucketTotals; short: PnlBucketTotals } {
  const long = emptyBucket();
  const short = emptyBucket();
  for (const r of rows) {
    addToBucket(r.side === "LONG" ? long : short, r);
  }
  return { long, short };
}

export function computePnlDecomposition(
  inputs: readonly HoldingPnlInput[],
  extraRealisedGbp = 0,
): PnlDecompositionResult {
  const rows: HoldingPnlRow[] = [];
  let localPnlGbp = 0;
  let fxPnlGbp = 0;
  let crossPnlGbp = 0;
  let totalPnlGbp = 0;
  let directTotalSum = 0;
  let totalMarketValueGbp = 0;
  let realisedGbp = extraRealisedGbp;
  let unrealisedGbp = 0;

  for (const inp of inputs) {
    if (!Number.isFinite(inp.quantity) || inp.quantity === 0) continue;
    const ccy = inp.currency.trim().toUpperCase();
    const fixedFx = fixedFxToGbp(ccy);
    const fx0 = fixedFx ?? inp.fx0ToGbp;
    const fx1 = fixedFx ?? inp.fx1ToGbp;
    if (!Number.isFinite(inp.p0) || !Number.isFinite(inp.p1) || !Number.isFinite(fx0) || !Number.isFinite(fx1)) continue;
    if (fx0 <= 0 || fx1 <= 0) continue;

    const d = decomposeHoldingPnl(inp.quantity, inp.p0, inp.p1, fx0, fx1);
    const directTotal = d.endValueGbp - d.startValueGbp;
    const rGbp = inp.realisedGbp ?? 0;
    const uGbp = inp.unrealisedAvcoGbp ?? d.totalPnlGbp;

    const row: HoldingPnlRow = {
      securityId: inp.securityId,
      symbol: inp.symbol.trim().toUpperCase(),
      exchange: inp.exchange.trim().toUpperCase(),
      listingId: inp.listingId,
      name: inp.name,
      assetClass: inp.assetClass,
      sector: resolveSectorLabel(inp.sector, inp.assetClass),
      currency: ccy,
      side: inp.quantity > 0 ? "LONG" : "SHORT",
      quantity: inp.quantity,
      p0: inp.p0,
      p1: inp.p1,
      fx0ToGbp: fx0,
      fx1ToGbp: fx1,
      startValueGbp: d.startValueGbp,
      marketValueGbp: d.endValueGbp,
      localPnlGbp: d.localPnlGbp,
      fxPnlGbp: d.fxPnlGbp,
      crossPnlGbp: d.crossPnlGbp,
      totalPnlGbp: d.totalPnlGbp,
      localReturnPct: d.localReturnPct,
      fxReturnPct: d.fxReturnPct,
      totalReturnPct: d.totalReturnPct,
      realisedGbp: rGbp,
      unrealisedAvcoGbp: uGbp,
      priceSource: inp.priceSource ?? null,
      stale: Boolean(inp.stale),
      truncated: Boolean(inp.truncated),
    };
    rows.push(row);

    localPnlGbp += d.localPnlGbp;
    fxPnlGbp += d.fxPnlGbp;
    crossPnlGbp += d.crossPnlGbp;
    totalPnlGbp += d.totalPnlGbp;
    directTotalSum += directTotal;
    totalMarketValueGbp += d.endValueGbp;
    realisedGbp += rGbp;
    unrealisedGbp += uGbp;
  }

  rows.sort((a, b) => Math.abs(b.totalPnlGbp) - Math.abs(a.totalPnlGbp) || a.symbol.localeCompare(b.symbol));
  const { long, short } = aggregateLongShort(rows);
  const topContributors = [...rows].filter((r) => r.totalPnlGbp > 0).sort((a, b) => b.totalPnlGbp - a.totalPnlGbp).slice(0, 6);
  const bottomContributors = [...rows].filter((r) => r.totalPnlGbp < 0).sort((a, b) => a.totalPnlGbp - b.totalPnlGbp).slice(0, 6);

  return {
    rows,
    totalPnlGbp,
    localPnlGbp,
    fxPnlGbp,
    crossPnlGbp,
    residualGbp: localPnlGbp + fxPnlGbp + crossPnlGbp - directTotalSum,
    totalMarketValueGbp,
    long,
    short,
    realisedGbp,
    unrealisedGbp,
    topContributors,
    bottomContributors,
    byCurrency: aggregateByCurrency(rows),
    bySector: aggregateBySector(rows),
  };
}
