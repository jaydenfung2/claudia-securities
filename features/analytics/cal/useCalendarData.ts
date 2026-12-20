import { useCallback, useEffect, useMemo, useState } from "react";
import { api, usePortfolio, type Position } from "@shared/api";
import { fetchYahooEarningsCalendar, fetchYahooQuoteSummary } from "@shared/market";
import { getPlatform } from "@shared/platform";
import { MACRO_SCHEDULE } from "./macroSchedule";
import {
  addDaysIso,
  mergeCalendarItems,
  type CatalystInput,
  type CorpActionInput,
  type EarningsInput,
  type PolyEventInput,
} from "./calEngine";
import type { CalendarItem, CustomCalEvent } from "./types";

interface MonListResponse {
  lists?: { symbols?: string[]; items?: { symbol?: string }[] }[];
  symbols?: string[];
}

interface CorpActionsResponse {
  actions?: {
    actionId?: string;
    id?: string;
    symbol?: string;
    ticker?: string;
    actionType?: string;
    type?: string;
    title?: string;
    effectiveDate?: string;
    exDate?: string;
    date?: string;
    eventDate?: string;
    ratioOrAmount?: string | number | null;
    amount?: string | number | null;
    currency?: string | null;
    note?: string | null;
  }[];
}

interface ThesisCatalystsResponse {
  catalysts?: {
    catalystId?: string;
    id?: string;
    symbol?: string;
    ticker?: string;
    title?: string;
    expectedDate?: string;
    date?: string;
    targetDate?: string;
    eventDate?: string;
    impact?: "high" | "medium" | "low";
    note?: string | null;
  }[];
}

interface PolyLinksResponse {
  links?: {
    linkId: string;
    ticker: string | null;
    eventSlug: string;
    eventTitle: string;
    role: string;
    note: string | null;
    endDate?: string | null;
    eventDate?: string | null;
  }[];
}

interface NasdaqEarningsResponse {
  data?: {
    rows?: {
      symbol?: string;
      name?: string;
      time?: string;
      epsForecast?: string;
    }[];
  };
}

function parseWatchlistSymbols(res: MonListResponse | null): string[] {
  if (!res) return [];
  const out: string[] = [];
  if (Array.isArray(res.symbols)) out.push(...res.symbols);
  for (const list of res.lists ?? []) {
    if (Array.isArray(list.symbols)) out.push(...list.symbols);
    for (const item of list.items ?? []) {
      if (item.symbol) out.push(item.symbol);
    }
  }
  return [...new Set(out.map((s) => s.trim().toUpperCase()).filter(Boolean))];
}

function parseEarningsForDate(rawBody: string, date: string): EarningsInput[] {
  try {
    const parsed = JSON.parse(rawBody) as NasdaqEarningsResponse;
    const rows = parsed.data?.rows ?? [];
    return rows
      .filter((r) => typeof r.symbol === "string" && r.symbol.trim() !== "")
      .map((r) => ({
        symbol: r.symbol!.trim().toUpperCase(),
        companyName: r.name ?? null,
        date,
        time: r.time ?? null,
        epsForecast: r.epsForecast ?? null,
      }));
  } catch {
    return [];
  }
}

function parseYahooVisEarnings(raw: unknown): EarningsInput[] {
  const doc = (raw as {
    finance?: { result?: { documents?: { columns?: { id?: string }[]; rows?: unknown[][] }[] }[] };
  } | null)?.finance?.result?.[0]?.documents?.[0];
  const rows = doc?.rows;
  if (!Array.isArray(rows)) return [];
  const colIds = (doc?.columns ?? []).map((c) => c.id ?? "");
  const idx = (name: string, fallback: number) => {
    const i = colIds.indexOf(name);
    return i >= 0 ? i : fallback;
  };
  const iSym = idx("ticker", 0);
  const iName = idx("companyshortname", 1);
  const iDate = idx("startdatetime", 2);
  const iTime = idx("startdatetimetype", 3);
  const iEst = idx("epsestimate", 4);
  const out: EarningsInput[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const sym = String(row[iSym] ?? "").trim().toUpperCase();
    const dtRaw = String(row[iDate] ?? "").trim().slice(0, 10);
    if (!sym || !/^\d{4}-\d{2}-\d{2}$/.test(dtRaw)) continue;
    out.push({
      symbol: sym,
      companyName: row[iName] ? String(row[iName]).trim() : null,
      date: dtRaw,
      time: row[iTime] ? String(row[iTime]).trim() : null,
      epsForecast: row[iEst] !== null && row[iEst] !== undefined ? String(row[iEst]) : null,
    });
  }
  return out;
}

function targetWeekdayDates(startDate: string, count: number): string[] {
  const dates: string[] = [];
  let offset = 0;
  while (dates.length < count && offset < count * 2) {
    const iso = addDaysIso(startDate, offset++);
    const d = new Date(`${iso}T12:00:00Z`).getUTCDay();
    if (d !== 0 && d !== 6) dates.push(iso);
  }
  return dates;
}

export interface CalendarDataState {
  items: CalendarItem[];
  customEvents: CustomCalEvent[];
  portfolioSymbols: string[];
  watchlistSymbols: string[];
  loading: boolean;
  updatedAt: string | null;
  sourcesLoaded: string[];
  reload: () => void;
}

export function useCalendarData(earningsStartDate: string, earningsDays = 10): CalendarDataState {
  const { portfolio } = usePortfolio();
  const [tick, setTick] = useState(0);
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [portfolioSymbols, setPortfolioSymbols] = useState<string[]>([]);
  const [watchlistSymbols, setWatchlistSymbols] = useState<string[]>([]);
  const [earnings, setEarnings] = useState<EarningsInput[]>([]);
  const [corpActions, setCorpActions] = useState<CorpActionInput[]>([]);
  const [catalysts, setCatalysts] = useState<CatalystInput[]>([]);
  const [polyEvents, setPolyEvents] = useState<PolyEventInput[]>([]);
  const [customEvents, setCustomEvents] = useState<CustomCalEvent[]>([]);
  const [sourcesLoaded, setSourcesLoaded] = useState<string[]>(["macro"]);

  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);

    const load = async () => {
      const portfolioId = portfolio?.portfolioId ?? null;
      const dates = targetWeekdayDates(earningsStartDate, Math.min(Math.max(earningsDays, 1), 15));
      const platform = getPlatform();

      const [posRes, monRes, corpRes, catRes, polyRes, customRes] = await Promise.all([
        portfolioId
          ? api.get<Position[]>(`/api/portfolio/${encodeURIComponent(portfolioId)}/positions`).catch(() => null)
          : Promise.resolve(null),
        api.get<MonListResponse>("/api/mon/lists").catch(() => null),
        api.get<CorpActionsResponse>("/api/corp/actions").catch(() => null),
        api.get<ThesisCatalystsResponse>("/api/thesis/catalysts").catch(() => null),
        api.get<PolyLinksResponse>("/api/poly/links").catch(() => null),
        api.get<{ events: CustomCalEvent[] }>("/api/cal/events").catch(() => null),
      ]);

      const earnDates = dates.slice(0, 7);
      const earnResults: EarningsInput[][] = [];
      if (platform.kind === "app" && earnDates.length > 0) {
        const raw = await fetchYahooEarningsCalendar(earnDates[0]!, addDaysIso(earnDates.at(-1)!, 1));
        earnResults.push(parseYahooVisEarnings(raw));
      } else {
        // Throttle Nasdaq earnings calendar requests (2 at a time) so Akamai does not tarpit bursts.
        for (let i = 0; i < earnDates.length; i += 2) {
          if (cancelled) return;
          const batch = earnDates.slice(i, i + 2);
          const batchRes = await Promise.all(
            batch.map(async (date) => {
              try {
                const res = await platform.external("nasdaq-api", `/api/calendar/earnings?date=${date}`);
                if (res.status < 200 || res.status >= 300) return [];
                return parseEarningsForDate(res.body, date);
              } catch {
                return [];
              }
            }),
          );
          earnResults.push(...batchRes);
        }
        if (earnResults.flat().length === 0 && earnDates.length > 0) {
          const raw = await fetchYahooEarningsCalendar(earnDates[0]!, addDaysIso(earnDates.at(-1)!, 1));
          earnResults.push(parseYahooVisEarnings(raw));
        }
      }

      if (cancelled) return;

      const loaded: string[] = ["macro"];

      const portSyms = posRes
        ? [...new Set(posRes.filter((p) => Number(p.quantity) !== 0).map((p) => p.symbol.toUpperCase()))]
        : [];
      if (posRes) loaded.push("portfolio");

      const watchSyms = parseWatchlistSymbols(monRes);
      if (monRes) loaded.push("watchlist");

      const parsedEarn = earnResults.flat();
      const extraCorp: CorpActionInput[] = [];
      const seenEarnKeys = new Set(parsedEarn.map((e) => `${e.symbol}|${e.date}`));

      const trackedUs = [...new Set([...portSyms, ...watchSyms])]
        .filter((s) => /^[A-Z0-9.-]{1,10}$/.test(s) && !s.includes(":"))
        .slice(0, 10);

      for (let i = 0; i < trackedUs.length; i += 3) {
        if (cancelled) return;
        const batch = trackedUs.slice(i, i + 3);
        const summaries = await Promise.all(
          batch.map(async (sym) => [sym, await fetchYahooQuoteSummary(sym).catch(() => null)] as const),
        );
        for (const [sym, summary] of summaries) {
          const earnFmt = summary?.calendarEvents?.earnings?.earningsDate?.[0]?.fmt;
          if (earnFmt && /^\d{4}-\d{2}-\d{2}$/.test(earnFmt) && !seenEarnKeys.has(`${sym}|${earnFmt}`)) {
            seenEarnKeys.add(`${sym}|${earnFmt}`);
            const avgEps = summary?.calendarEvents?.earnings?.earningsAverage?.raw;
            parsedEarn.push({
              symbol: sym,
              companyName: null,
              date: earnFmt,
              time: null,
              epsForecast: typeof avgEps === "number" && Number.isFinite(avgEps) ? avgEps.toFixed(2) : null,
            });
          }
          const exDivFmt = summary?.calendarEvents?.exDividendDate?.fmt;
          if (exDivFmt && /^\d{4}-\d{2}-\d{2}$/.test(exDivFmt)) {
            extraCorp.push({
              id: `yahoo-exdiv-${sym}-${exDivFmt}`,
              symbol: sym,
              actionType: "dividend",
              title: `${sym} ex-dividend`,
              date: exDivFmt,
              amount: null,
              currency: null,
              note: "Yahoo Finance calendar",
            });
          }
        }
      }
      if (parsedEarn.length > 0) loaded.push("earnings");

      const parsedCorp: CorpActionInput[] = (corpRes?.actions ?? [])
        .map((a) => ({
          id: a.actionId ?? a.id,
          symbol: a.symbol ?? a.ticker ?? null,
          actionType: a.actionType ?? a.type ?? null,
          title: a.title ?? null,
          date: a.effectiveDate ?? a.exDate ?? a.eventDate ?? a.date ?? "",
          amount:
            a.ratioOrAmount !== undefined && a.ratioOrAmount !== null
              ? String(a.ratioOrAmount)
              : a.amount !== undefined && a.amount !== null
                ? String(a.amount)
                : null,
          currency: a.currency ?? null,
          note: a.note ?? null,
        }))
        .filter((a) => a.date !== "");
      const seenCorpKeys = new Set(parsedCorp.map((c) => `${(c.symbol ?? "").toUpperCase()}|${c.date}|${c.actionType ?? ""}`));
      for (const ec of extraCorp) {
        const key = `${(ec.symbol ?? "").toUpperCase()}|${ec.date}|${ec.actionType ?? ""}`;
        if (!seenCorpKeys.has(key)) {
          seenCorpKeys.add(key);
          parsedCorp.push(ec);
        }
      }
      if (corpRes || extraCorp.length > 0) loaded.push("corp");

      const parsedCat: CatalystInput[] = (catRes?.catalysts ?? [])
        .map((k) => ({
          id: k.catalystId ?? k.id,
          symbol: k.symbol ?? k.ticker ?? null,
          title: k.title ?? "",
          date: k.expectedDate ?? k.eventDate ?? k.targetDate ?? k.date ?? "",
          impact: k.impact ?? null,
          note: k.note ?? null,
        }))
        .filter((k) => k.date !== "" && k.title !== "");
      if (catRes) loaded.push("catalysts");

      const parsedPoly: PolyEventInput[] = (polyRes?.links ?? [])
        .map((p) => ({
          id: p.linkId,
          symbol: p.ticker,
          title: p.eventTitle,
          date: p.eventDate ?? p.endDate ?? null,
          slug: p.eventSlug,
          role: p.role,
          note: p.note,
        }))
        .filter((p) => p.date !== null && p.date !== "");
      if (polyRes) loaded.push("poly");

      const parsedCustom = customRes?.events ?? [];
      if (customRes) loaded.push("custom");

      setPortfolioSymbols(portSyms);
      setWatchlistSymbols(watchSyms);
      setEarnings(parsedEarn);
      setCorpActions(parsedCorp);
      setCatalysts(parsedCat);
      setPolyEvents(parsedPoly);
      setCustomEvents(parsedCustom);
      setSourcesLoaded(loaded);
      setUpdatedAt(new Date().toISOString());
      setLoading(false);
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [portfolio?.portfolioId, earningsStartDate, earningsDays, tick]);

  const items = useMemo(
    () =>
      mergeCalendarItems({
        macroSchedule: MACRO_SCHEDULE,
        earnings,
        corporateActions: corpActions,
        catalysts,
        polyEvents,
        customEvents,
        portfolioSymbols,
        watchlistSymbols,
      }),
    [earnings, corpActions, catalysts, polyEvents, customEvents, portfolioSymbols, watchlistSymbols],
  );

  return {
    items,
    customEvents,
    portfolioSymbols,
    watchlistSymbols,
    loading,
    updatedAt,
    sourcesLoaded,
    reload,
  };
}
