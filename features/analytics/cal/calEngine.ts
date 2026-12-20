import type { MacroScheduleEvent } from "./macroSchedule";
import type {
  CalendarCategory,
  CalendarImpact,
  CalendarItem,
  CalendarScope,
  CustomCalEvent,
} from "./types";

export interface EarningsInput {
  symbol: string;
  companyName?: string | null;
  date: string; // YYYY-MM-DD
  time?: string | null; // e.g. "BMO", "AMC", "time-pre-market"
  epsForecast?: string | null;
}

export interface CorpActionInput {
  id?: string;
  symbol?: string | null;
  actionType?: string | null;
  title?: string | null;
  date: string; // YYYY-MM-DD
  amount?: string | null;
  currency?: string | null;
  note?: string | null;
}

export interface CatalystInput {
  id?: string;
  symbol?: string | null;
  title: string;
  date: string; // YYYY-MM-DD
  impact?: CalendarImpact | null;
  note?: string | null;
}

export interface PolyEventInput {
  id?: string;
  symbol?: string | null;
  title: string;
  date?: string | null; // YYYY-MM-DD
  slug?: string | null;
  role?: string | null;
  note?: string | null;
}

export interface CalendarSources {
  macroSchedule?: readonly MacroScheduleEvent[];
  earnings?: readonly EarningsInput[];
  corporateActions?: readonly CorpActionInput[];
  catalysts?: readonly CatalystInput[];
  polyEvents?: readonly PolyEventInput[];
  customEvents?: readonly CustomCalEvent[];
  portfolioSymbols?: Iterable<string>;
  watchlistSymbols?: Iterable<string>;
}

export interface CalendarFilter {
  scope?: CalendarScope | "all" | null;
  category?: CalendarCategory | "all" | null;
  symbol?: string | null;
  includeMacroWithSymbol?: boolean;
  fromDate?: string | null;
  toDate?: string | null;
}

export interface MonthCell {
  date: string; // YYYY-MM-DD
  inMonth: boolean;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const IMPACT_RANK: Record<CalendarImpact, number> = { high: 0, medium: 1, low: 2 };

function normSymbol(raw?: string | null): string | null {
  const s = (raw ?? "").trim().toUpperCase();
  return s || null;
}

function normDate(raw?: string | null): string | null {
  const s = (raw ?? "").trim().slice(0, 10);
  return ISO_DATE_RE.test(s) ? s : null;
}

function resolveScope(
  symbol: string | null,
  portfolioSet: ReadonlySet<string>,
  watchSet: ReadonlySet<string>,
): CalendarScope {
  if (!symbol) return "market";
  if (portfolioSet.has(symbol)) return "portfolio";
  if (watchSet.has(symbol)) return "watchlist";
  return "market";
}

function earningsTimeUk(raw?: string | null): string | null {
  if (!raw) return null;
  const t = raw.toLowerCase();
  if (t.includes("pre") || t === "bmo") return "BMO";
  if (t.includes("after") || t === "amc") return "AMC";
  return raw.trim() || null;
}

function dedupeKey(item: CalendarItem): string {
  const titleNorm = item.title.trim().toLowerCase().replace(/\s+/g, " ");
  return `${item.eventDate}|${item.category}|${item.symbol ?? ""}|${titleNorm}`;
}

export function sortCalendarItems(items: readonly CalendarItem[]): CalendarItem[] {
  return [...items].sort((a, b) => {
    if (a.eventDate !== b.eventDate) return a.eventDate < b.eventDate ? -1 : 1;
    const ta = a.timeUk ?? "99:99";
    const tb = b.timeUk ?? "99:99";
    if (ta !== tb) return ta < tb ? -1 : 1;
    const ia = IMPACT_RANK[a.impact];
    const ib = IMPACT_RANK[b.impact];
    if (ia !== ib) return ia - ib;
    return a.title.localeCompare(b.title, "en-GB", { sensitivity: "base" });
  });
}

/**
 * Normalizes, scope-tags, deduplicates, and sorts events across all calendar sources.
 */
export function mergeCalendarItems(sources: CalendarSources): CalendarItem[] {
  const portfolioSet = new Set(
    Array.from(sources.portfolioSymbols ?? [], (s) => s.trim().toUpperCase()).filter(Boolean),
  );
  const watchSet = new Set(
    Array.from(sources.watchlistSymbols ?? [], (s) => s.trim().toUpperCase()).filter(Boolean),
  );

  const merged: CalendarItem[] = [];
  const seen = new Set<string>();

  const push = (item: CalendarItem) => {
    const key = dedupeKey(item);
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(item);
  };

  for (const m of sources.macroSchedule ?? []) {
    const eventDate = normDate(m.date);
    if (!eventDate) continue;
    push({
      id: m.id,
      title: m.title,
      eventDate,
      timeUk: m.timeUk || null,
      category: "macro",
      scope: "market",
      impact: m.impact,
      symbol: null,
      source: "macro_schedule",
      note: m.note || null,
    });
  }

  for (const e of sources.earnings ?? []) {
    const eventDate = normDate(e.date);
    const symbol = normSymbol(e.symbol);
    if (!eventDate || !symbol) continue;
    const scope = resolveScope(symbol, portfolioSet, watchSet);
    const noteParts: string[] = [];
    if (e.companyName?.trim()) noteParts.push(e.companyName.trim());
    if (e.epsForecast?.trim()) noteParts.push(`Est. EPS ${e.epsForecast.trim()}`);
    push({
      id: `earn:${symbol}:${eventDate}`,
      title: `${symbol} Earnings`,
      eventDate,
      timeUk: earningsTimeUk(e.time),
      category: "earnings",
      scope,
      impact: scope === "portfolio" ? "high" : scope === "watchlist" ? "medium" : "low",
      symbol,
      source: "nasdaq_earnings",
      note: noteParts.length > 0 ? noteParts.join(" · ") : null,
    });
  }

  for (const c of sources.corporateActions ?? []) {
    const eventDate = normDate(c.date);
    if (!eventDate) continue;
    const symbol = normSymbol(c.symbol);
    const kind = (c.actionType ?? "").toLowerCase();
    const isDividend = kind.includes("div");
    const category: CalendarCategory = isDividend ? "dividend" : "corp_action";
    const defaultTitle = symbol
      ? isDividend
        ? `${symbol} Dividend${c.amount ? ` (${c.amount}${c.currency ? ` ${c.currency}` : ""})` : ""}`
        : `${symbol} ${c.actionType?.trim() || "Corporate Action"}`
      : c.title?.trim() || "Corporate Action";
    const scope = resolveScope(symbol, portfolioSet, watchSet);
    push({
      id: c.id ? `corp:${c.id}` : `corp:${symbol ?? "mkt"}:${category}:${eventDate}:${defaultTitle}`,
      title: c.title?.trim() || defaultTitle,
      eventDate,
      timeUk: null,
      category,
      scope,
      impact: scope === "portfolio" ? "medium" : "low",
      symbol,
      source: "corp_action",
      note: c.note?.trim() || null,
    });
  }

  for (const k of sources.catalysts ?? []) {
    const eventDate = normDate(k.date);
    if (!eventDate || !k.title.trim()) continue;
    const symbol = normSymbol(k.symbol);
    const scope = resolveScope(symbol, portfolioSet, watchSet);
    push({
      id: k.id ? `cat:${k.id}` : `cat:${symbol ?? "mkt"}:${eventDate}:${k.title.trim()}`,
      title: k.title.trim(),
      eventDate,
      timeUk: null,
      category: "catalyst",
      scope,
      impact: k.impact ?? (scope === "portfolio" ? "high" : "medium"),
      symbol,
      source: "thesis_catalyst",
      note: k.note?.trim() || null,
    });
  }

  for (const p of sources.polyEvents ?? []) {
    const eventDate = normDate(p.date);
    if (!eventDate || !p.title.trim()) continue;
    const symbol = normSymbol(p.symbol);
    const scope = resolveScope(symbol, portfolioSet, watchSet);
    push({
      id: p.id ? `poly:${p.id}` : `poly:${p.slug ?? p.title}:${eventDate}`,
      title: p.title.trim(),
      eventDate,
      timeUk: null,
      category: p.role === "macro" ? "macro" : "catalyst",
      scope,
      impact: p.role === "catalyst" || scope === "portfolio" ? "medium" : "low",
      symbol,
      source: "polymarket",
      note: p.note?.trim() || (p.role ? `Polymarket (${p.role})` : "Polymarket event"),
      url: p.slug ? `https://polymarket.com/event/${encodeURIComponent(p.slug)}` : null,
    });
  }

  for (const u of sources.customEvents ?? []) {
    const eventDate = normDate(u.eventDate);
    if (!eventDate || !u.title.trim()) continue;
    const symbol = normSymbol(u.symbol);
    const scope = resolveScope(symbol, portfolioSet, watchSet);
    push({
      id: `custom:${u.eventId}`,
      title: u.title.trim(),
      eventDate,
      timeUk: u.timeUk || null,
      category: u.category,
      scope,
      impact: u.impact,
      symbol,
      source: "custom",
      note: u.note || null,
      customEventId: u.eventId,
    });
  }

  return sortCalendarItems(merged);
}

export function filterCalendarItems(items: readonly CalendarItem[], filter: CalendarFilter): CalendarItem[] {
  const symbol = normSymbol(filter.symbol);
  const fromDate = normDate(filter.fromDate);
  const toDate = normDate(filter.toDate);
  const scope = filter.scope && filter.scope !== "all" ? filter.scope : null;
  const category = filter.category && filter.category !== "all" ? filter.category : null;

  return items.filter((item) => {
    if (scope && item.scope !== scope) return false;
    if (category && item.category !== category) return false;
    if (symbol && item.symbol !== symbol) {
      if (!(filter.includeMacroWithSymbol && item.category === "macro")) return false;
    }
    if (fromDate && item.eventDate < fromDate) return false;
    if (toDate && item.eventDate > toDate) return false;
    return true;
  });
}

function toIsoDate(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Builds a 6x7 Monday-first calendar matrix for the given year and 0-based month index. */
export function buildMonthMatrix(year: number, monthIndex0: number): MonthCell[][] {
  const first = new Date(Date.UTC(year, monthIndex0, 1));
  const offsetMon = (first.getUTCDay() + 6) % 7; // Mon=0 ... Sun=6
  const start = new Date(Date.UTC(year, monthIndex0, 1 - offsetMon));

  const weeks: MonthCell[][] = [];
  for (let w = 0; w < 6; w++) {
    const row: MonthCell[] = [];
    for (let d = 0; d < 7; d++) {
      const cur = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + w * 7 + d));
      row.push({
        date: toIsoDate(cur),
        inMonth: cur.getUTCMonth() === monthIndex0 && cur.getUTCFullYear() === year,
      });
    }
    weeks.push(row);
  }
  return weeks;
}

export function addDaysIso(isoDate: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return isoDate;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return toIsoDate(d);
}

/** Human-readable relative countdown between an ISO event date and today's ISO date. */
export function countdownLabel(eventDate: string, todayIso: string): string {
  const evMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(eventDate);
  const tdMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayIso);
  if (!evMatch || !tdMatch) return eventDate;
  const evUtc = Date.UTC(Number(evMatch[1]), Number(evMatch[2]) - 1, Number(evMatch[3]));
  const tdUtc = Date.UTC(Number(tdMatch[1]), Number(tdMatch[2]) - 1, Number(tdMatch[3]));
  const diffDays = Math.round((evUtc - tdUtc) / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Tomorrow";
  if (diffDays === -1) return "Yesterday";
  if (diffDays > 1) return `T-${diffDays}d`;
  return `T+${Math.abs(diffDays)}d`;
}
