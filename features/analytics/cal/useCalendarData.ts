import { useCallback, useEffect, useMemo, useState } from "react";
import { api, usePortfolio, type Position } from "@shared/api";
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
    exDate?: string;
    date?: string;
    eventDate?: string;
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

      const [posRes, monRes, corpRes, catRes, polyRes, customRes, earnResults] = await Promise.all([
        portfolioId
          ? api.get<Position[]>(`/api/portfolio/${encodeURIComponent(portfolioId)}/positions`).catch(() => null)
          : Promise.resolve(null),
        api.get<MonListResponse>("/api/mon/lists").catch(() => null),
        api.get<CorpActionsResponse>("/api/corp/actions").catch(() => null),
        api.get<ThesisCatalystsResponse>("/api/thesis/catalysts").catch(() => null),
        api.get<PolyLinksResponse>("/api/poly/links").catch(() => null),
        api.get<{ events: CustomCalEvent[] }>("/api/cal/events").catch(() => null),
        Promise.all(
          dates.map(async (date) => {
            try {
              const res = await platform.external("nasdaq-api", `/api/calendar/earnings?date=${date}`);
              if (res.status < 200 || res.status >= 300) return [];
              return parseEarningsForDate(res.body, date);
            } catch {
              return [];
            }
          }),
        ),
      ]);

      if (cancelled) return;

      const loaded: string[] = ["macro"];

      const portSyms = posRes
        ? [...new Set(posRes.filter((p) => Number(p.quantity) !== 0).map((p) => p.symbol.toUpperCase()))]
        : [];
      if (posRes) loaded.push("portfolio");

      const watchSyms = parseWatchlistSymbols(monRes);
      if (monRes) loaded.push("watchlist");

      const parsedEarn = earnResults.flat();
      if (parsedEarn.length > 0) loaded.push("earnings");

      const parsedCorp: CorpActionInput[] = (corpRes?.actions ?? [])
        .map((a) => ({
          id: a.actionId ?? a.id,
          symbol: a.symbol ?? a.ticker ?? null,
          actionType: a.actionType ?? a.type ?? null,
          title: a.title ?? null,
          date: a.exDate ?? a.eventDate ?? a.date ?? "",
          amount: a.amount !== undefined && a.amount !== null ? String(a.amount) : null,
          currency: a.currency ?? null,
          note: a.note ?? null,
        }))
        .filter((a) => a.date !== "");
      if (corpRes) loaded.push("corp");

      const parsedCat: CatalystInput[] = (catRes?.catalysts ?? [])
        .map((k) => ({
          id: k.catalystId ?? k.id,
          symbol: k.symbol ?? k.ticker ?? null,
          title: k.title ?? "",
          date: k.eventDate ?? k.targetDate ?? k.date ?? "",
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
