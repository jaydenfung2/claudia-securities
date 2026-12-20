import type { Bar, Position, Trade } from "@shared/api";
import type { AlertEvent } from "@features/operations/alert/types";
import type { CustomCalEvent } from "@features/analytics/cal/types";

export const US_MICS = new Set(["XNAS", "XNYS", "ARCX", "XASE", "BATS", "IEXG"]);

export interface BriefFxSpec {
  pair: string;
  label: string;
  decimals: number;
  isIndex: boolean;
  yahooSymbol: string;
}

export const BRIEF_FX_PAIRS: readonly BriefFxSpec[] = [
  { pair: "GBPUSD", label: "GBP/USD", decimals: 4, isIndex: false, yahooSymbol: "GBPUSD=X" },
  { pair: "EURGBP", label: "EUR/GBP", decimals: 4, isIndex: false, yahooSymbol: "EURGBP=X" },
  { pair: "USDJPY", label: "USD/JPY", decimals: 2, isIndex: false, yahooSymbol: "USDJPY=X" },
  { pair: "DX-Y.NYB", label: "DXY", decimals: 2, isIndex: true, yahooSymbol: "DX-Y.NYB" },
];

export interface MoverRow {
  key: string;
  symbol: string;
  listingId: string | null;
  name: string;
  currency: string;
  source: "Portfolio" | "Watchlist";
  side: "LONG" | "SHORT" | "WATCH";
  price: number | null;
  prevClose: number | null;
  changePct: number | null;
  stale: boolean;
}

export interface FxMoveRow {
  pair: string;
  label: string;
  decimals: number;
  isIndex: boolean;
  spot: number | null;
  prevClose: number | null;
  changePct: number | null;
  source: string | null;
  stale: boolean;
}

export interface RecentFilingItem {
  symbol: string;
  listingId: string;
  form: string;
  filed: string;
  description: string;
  url: string;
  accession: string;
}

export interface PendingProposalRow {
  portfolioId: string;
  portfolioName: string;
  trade: Trade;
}

export interface SectionState<T> {
  data: T;
  ok: boolean;
  error: string | null;
}

export function isUsExchange(exchange: string): boolean {
  return US_MICS.has(exchange.trim().toUpperCase());
}

/** Filters positions to active non-cash US equity holdings, unique by listingId, capped at `limit`. */
export function pickUsHoldings(positions: readonly Position[], limit = 5): { symbol: string; listingId: string; name: string }[] {
  const seen = new Set<string>();
  const out: { symbol: string; listingId: string; name: string }[] = [];
  for (const p of positions) {
    const qty = Number(p.quantity);
    if (!Number.isFinite(qty) || qty === 0) continue;
    const ex = p.exchange.trim().toUpperCase();
    if (ex === "CASH" || !isUsExchange(ex)) continue;
    const sym = p.symbol.trim().toUpperCase();
    const listingId = `${ex}:${sym}`;
    if (seen.has(listingId)) continue;
    seen.add(listingId);
    out.push({ symbol: sym, listingId, name: p.name });
    if (out.length >= limit) break;
  }
  return out;
}

/** Computes 1D percentage change from price and previous close. Returns null if invalid. */
export function computePctChange(price: number | null, prevClose: number | null): number | null {
  if (price === null || prevClose === null) return null;
  if (!Number.isFinite(price) || !Number.isFinite(prevClose) || prevClose <= 0) return null;
  return ((price - prevClose) / prevClose) * 100;
}

/** Sorts movers by absolute 1D % move descending (nulls last), then symbol ascending. */
export function sortMovers(rows: readonly MoverRow[], limit?: number): MoverRow[] {
  const sorted = [...rows].sort((a, b) => {
    const aHas = a.changePct !== null && Number.isFinite(a.changePct);
    const bHas = b.changePct !== null && Number.isFinite(b.changePct);
    if (aHas && !bHas) return -1;
    if (!aHas && bHas) return 1;
    if (aHas && bHas) {
      const diff = Math.abs(b.changePct as number) - Math.abs(a.changePct as number);
      if (Math.abs(diff) > 1e-12) return diff;
    }
    return a.symbol.localeCompare(b.symbol);
  });
  return limit !== undefined && limit >= 0 ? sorted.slice(0, limit) : sorted;
}

/** Splits movers into gainers, losers, and top absolute movers. */
export function splitMovers(rows: readonly MoverRow[], limit = 10): {
  gainers: MoverRow[];
  losers: MoverRow[];
  top: MoverRow[];
} {
  const valid = rows.filter((r) => r.changePct !== null && Number.isFinite(r.changePct));
  const gainers = [...valid]
    .filter((r) => (r.changePct as number) > 0)
    .sort((a, b) => (b.changePct as number) - (a.changePct as number) || a.symbol.localeCompare(b.symbol))
    .slice(0, limit);
  const losers = [...valid]
    .filter((r) => (r.changePct as number) < 0)
    .sort((a, b) => (a.changePct as number) - (b.changePct as number) || a.symbol.localeCompare(b.symbol))
    .slice(0, limit);
  return { gainers, losers, top: sortMovers(rows, limit) };
}

/** Computes FX move row from daily bars sorted oldest-first. */
export function computeFxMove(
  spec: BriefFxSpec,
  bars: readonly Bar[],
  source: string | null,
  stale = false,
): FxMoveRow {
  const clean = bars.filter((b) => Number.isFinite(b.close) && b.close > 0);
  if (clean.length === 0) {
    return { pair: spec.pair, label: spec.label, decimals: spec.decimals, isIndex: spec.isIndex, spot: null, prevClose: null, changePct: null, source, stale };
  }
  const latest = clean[clean.length - 1]!;
  const prev = clean.length >= 2 ? clean[clean.length - 2]! : null;
  return {
    pair: spec.pair,
    label: spec.label,
    decimals: spec.decimals,
    isIndex: spec.isIndex,
    spot: latest.close,
    prevClose: prev?.close ?? null,
    changePct: computePctChange(latest.close, prev?.close ?? null),
    source,
    stale,
  };
}

/** Parses Yahoo v8 chart JSON into ascending daily bars. */
export function parseYahooChartBars(body: string): Bar[] {
  try {
    const parsed = JSON.parse(body) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
              volume?: Array<number | null>;
            }>;
          };
        }> | null;
      };
    };
    const hit = parsed.chart?.result?.[0];
    const ts = hit?.timestamp ?? [];
    const q = hit?.indicators?.quote?.[0];
    if (!q || ts.length === 0) return [];
    const byDate = new Map<string, Bar>();
    for (let i = 0; i < ts.length; i++) {
      const t = ts[i];
      const c = q.close?.[i];
      if (typeof t !== "number" || !Number.isFinite(t) || typeof c !== "number" || !Number.isFinite(c) || c <= 0) continue;
      const date = new Date(t * 1000).toISOString().slice(0, 10);
      const o = typeof q.open?.[i] === "number" && Number.isFinite(q.open[i]) ? (q.open[i] as number) : c;
      const h = typeof q.high?.[i] === "number" && Number.isFinite(q.high[i]) ? (q.high[i] as number) : Math.max(o, c);
      const l = typeof q.low?.[i] === "number" && Number.isFinite(q.low[i]) ? (q.low[i] as number) : Math.min(o, c);
      const v = typeof q.volume?.[i] === "number" && Number.isFinite(q.volume[i]) ? (q.volume[i] as number) : null;
      byDate.set(date, { date, open: o, high: h, low: l, close: c, volume: v });
    }
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  } catch {
    return [];
  }
}

const IMPACT_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

/** Filters calendar events matching `todayIso` (YYYY-MM-DD), sorted by time UK, impact, title. */
export function filterTodaysEvents(events: readonly CustomCalEvent[], todayIso: string): CustomCalEvent[] {
  return [...events]
    .filter((e) => e.eventDate === todayIso)
    .sort((a, b) => {
      const ta = a.timeUk ?? "99:99";
      const tb = b.timeUk ?? "99:99";
      if (ta !== tb) return ta.localeCompare(tb);
      const ia = IMPACT_RANK[a.impact] ?? 9;
      const ib = IMPACT_RANK[b.impact] ?? 9;
      if (ia !== ib) return ia - ib;
      return a.title.localeCompare(b.title);
    });
}

/** Extracts unacknowledged alerts sorted newest-first. */
export function filterUnackedAlerts(events: readonly AlertEvent[]): AlertEvent[] {
  return [...events]
    .filter((e) => !e.acked)
    .sort((a, b) => b.triggeredAt.localeCompare(a.triggeredAt));
}

/** Extracts pending trade sign-off proposals (`status === "proposed"`), newest-first. */
export function extractPendingProposals(
  entries: readonly { portfolioId: string; portfolioName: string; trades: readonly Trade[] }[],
): PendingProposalRow[] {
  const out: PendingProposalRow[] = [];
  for (const entry of entries) {
    for (const trade of entry.trades) {
      if (trade.status === "proposed") {
        out.push({ portfolioId: entry.portfolioId, portfolioName: entry.portfolioName, trade });
      }
    }
  }
  return out.sort((a, b) => b.trade.createdAt.localeCompare(a.trade.createdAt));
}

/** Safely unwraps a PromiseSettledResult into a section state without throwing. */
export function settleSection<T>(
  result: PromiseSettledResult<T>,
  fallback: T,
  label: string,
): SectionState<T> {
  if (result.status === "fulfilled") {
    return { data: result.value, ok: true, error: null };
  }
  const msg = result.reason instanceof Error && result.reason.message ? result.reason.message : `${label} unavailable.`;
  return { data: fallback, ok: false, error: msg };
}

export interface BriefSummaryInput {
  movers: SectionState<MoverRow[]>;
  fx: SectionState<FxMoveRow[]>;
  calendar: SectionState<CustomCalEvent[]>;
  alerts: SectionState<AlertEvent[]>;
  proposals: SectionState<PendingProposalRow[]>;
  filings: SectionState<RecentFilingItem[]>;
}

export interface BriefSummary {
  moversCount: number;
  fxLoaded: number;
  fxTotal: number;
  eventsCount: number;
  alertsCount: number;
  proposalsCount: number;
  filingsCount: number;
  failedSections: string[];
}

export function buildBriefSummary(input: BriefSummaryInput): BriefSummary {
  const failedSections: string[] = [];
  if (!input.movers.ok) failedSections.push("Movers");
  if (!input.fx.ok) failedSections.push("FX");
  if (!input.calendar.ok) failedSections.push("Calendar");
  if (!input.alerts.ok) failedSections.push("Alerts");
  if (!input.proposals.ok) failedSections.push("Proposals");
  if (!input.filings.ok) failedSections.push("Filings");

  return {
    moversCount: input.movers.data.length,
    fxLoaded: input.fx.data.filter((f) => f.spot !== null).length,
    fxTotal: input.fx.data.length,
    eventsCount: input.calendar.data.length,
    alertsCount: input.alerts.data.length,
    proposalsCount: input.proposals.data.length,
    filingsCount: input.filings.data.length,
    failedSections,
  };
}
