import { useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatDay, todayUk } from "@shared/format";
import { openExternalUrl } from "@shared/platform";
import {
  Button,
  DataTable,
  EmptyState,
  LoadingRows,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { buildMonthMatrix, countdownLabel, filterCalendarItems } from "../calEngine";
import {
  CALENDAR_CATEGORIES,
  CALENDAR_SCOPES,
  type CalendarCategory,
  type CalendarItem,
  type CalendarScope,
} from "../types";
import { useCalendarData } from "../useCalendarData";
import "../cal.css";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

const CAT_LABELS: Record<CalendarCategory, string> = {
  macro: "Macro",
  earnings: "Earnings",
  dividend: "Dividend",
  corp_action: "Corp Action",
  catalyst: "Catalyst",
  custom: "Custom",
};

const SCOPE_LABELS: Record<CalendarScope, string> = {
  portfolio: "Portfolio",
  watchlist: "Watchlist",
  market: "Market",
};

function parseMonthOption(raw: string | undefined, fallbackIso: string): { year: number; month: number } {
  if (raw && /^\d{4}-\d{2}$/.test(raw)) {
    const y = Number(raw.slice(0, 4));
    const m = Number(raw.slice(5, 7)) - 1;
    if (y >= 2000 && y <= 2100 && m >= 0 && m <= 11) return { year: y, month: m };
  }
  return { year: Number(fallbackIso.slice(0, 4)), month: Number(fallbackIso.slice(5, 7)) - 1 };
}

function monthKey(year: number, month: number): string {
  return `${year}-${String(month + 1).padStart(2, "0")}`;
}

const MONTH_TITLE_FMT = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

function monthTitle(year: number, month: number): string {
  return MONTH_TITLE_FMT.format(new Date(Date.UTC(year, month, 1)));
}

function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const d = new Date(Date.UTC(year, month + delta, 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() };
}

export default function Calendar({ ticker, options }: FeaturePageProps) {
  const today = todayUk();
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();

  const initialYm = parseMonthOption(options["month"], today);
  const [view, setView] = useState(initialYm);
  const [selectedDate, setSelectedDate] = useState<string>(today);

  const scopeOpt = options["scope"]?.toLowerCase();
  const scopeFilter: CalendarScope | "all" =
    scopeOpt && (CALENDAR_SCOPES as readonly string[]).includes(scopeOpt) ? (scopeOpt as CalendarScope) : "all";

  const catOpt = options["cat"]?.toLowerCase();
  const catFilter: CalendarCategory | "all" =
    catOpt && (CALENDAR_CATEGORIES as readonly string[]).includes(catOpt) ? (catOpt as CalendarCategory) : "all";

  const curMonth = monthKey(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1);
  const viewMonth = monthKey(view.year, view.month);
  const earningsAnchor = viewMonth === curMonth ? today : `${viewMonth}-01`;
  const { items, loading, updatedAt, sourcesLoaded, reload } = useCalendarData(earningsAnchor, 7);
  const [tickerMode, setTickerMode] = useState<"with_macro" | "only">("with_macro");

  const filtered = useMemo(
    () =>
      filterCalendarItems(items, {
        scope: scopeFilter,
        category: catFilter,
        symbol: ticker,
        includeMacroWithSymbol: tickerMode === "with_macro",
      }),
    [items, scopeFilter, catFilter, ticker, tickerMode],
  );

  const byDate = useMemo(() => {
    const map = new Map<string, CalendarItem[]>();
    for (const item of filtered) {
      const list = map.get(item.eventDate);
      if (list) list.push(item);
      else map.set(item.eventDate, [item]);
    }
    return map;
  }, [filtered]);

  const weeks = useMemo(() => buildMonthMatrix(view.year, view.month), [view.year, view.month]);
  const selectedItems = byDate.get(selectedDate) ?? [];

  useWindowStatus({
    source: `Sources: ${sourcesLoaded.join(", ")}`,
    rows: filtered.length,
    updatedAt,
    stale: false,
  });

  const navigateMonth = (next: { year: number; month: number }) => {
    setView(next);
    setOptions({ month: monthKey(next.year, next.month) });
  };

  const detailColumns: Column<CalendarItem>[] = [
    {
      key: "time",
      header: "Time",
      width: "84px",
      render: (r) => r.timeUk ?? <span className="rs-muted">TBD</span>,
      sortValue: (r) => r.timeUk ?? "99:99",
    },
    {
      key: "cat",
      header: "Category",
      width: "96px",
      render: (r) => <span className="cal-badge">{CAT_LABELS[r.category]}</span>,
      sortValue: (r) => r.category,
    },
    {
      key: "scope",
      header: "Scope",
      width: "84px",
      render: (r) => <span className={`cal-badge cal-badge--${r.scope}`}>{SCOPE_LABELS[r.scope]}</span>,
      sortValue: (r) => r.scope,
    },
    {
      key: "impact",
      header: "Impact",
      width: "74px",
      render: (r) => <span className={`cal-badge cal-badge--${r.impact}`}>{r.impact}</span>,
      sortValue: (r) => r.impact,
    },
    {
      key: "symbol",
      header: "Symbol",
      width: "78px",
      render: (r) =>
        r.symbol ? (
          <button type="button" className="rs-link" onClick={() => setActiveTicker(r.symbol!)}>
            <strong>{r.symbol}</strong>
          </button>
        ) : (
          <span className="rs-muted">MKT</span>
        ),
      sortValue: (r) => r.symbol ?? "",
    },
    {
      key: "title",
      header: "Event",
      render: (r) =>
        r.url ? (
          <button type="button" className="rs-link" onClick={() => void openExternalUrl(r.url!)}>
            {r.title}
          </button>
        ) : (
          r.title
        ),
      sortValue: (r) => r.title,
    },
    {
      key: "note",
      header: "Notes",
      render: (r) => r.note ?? <span className="rs-muted">—</span>,
    },
  ];

  return (
    <div className="page">
      <div className="cal-toolbar">
        <div className="cal-month-nav">
          <Button onClick={() => navigateMonth(shiftMonth(view.year, view.month, -1))}>Prev</Button>
          <span className="cal-month-label">{monthTitle(view.year, view.month)}</span>
          <Button onClick={() => navigateMonth(shiftMonth(view.year, view.month, 1))}>Next</Button>
          <Button
            onClick={() => {
              const cur = parseMonthOption(undefined, today);
              navigateMonth(cur);
              setSelectedDate(today);
            }}
          >
            Today
          </Button>
        </div>
        <div className="rs-actions">
          {ticker && (
            <Button
              className="rs-on"
              onClick={() => setTickerMode((m) => (m === "with_macro" ? "only" : "with_macro"))}
            >
              {tickerMode === "with_macro" ? `${ticker.toUpperCase()} + Macro` : `${ticker.toUpperCase()} Only`}
            </Button>
          )}
          <Button onClick={reload}>Refresh</Button>
          <Button onClick={() => setSubpage("AGENDA")}>Agenda</Button>
          <Button onClick={() => setSubpage("CUSTOM")}>Custom Events</Button>
        </div>
      </div>

      <div className="cal-filters">
        <div className="rs-group">
          <span className="rs-group__label">Scope</span>
          <Button className={scopeFilter === "all" ? "rs-on" : undefined} onClick={() => setOptions({ scope: null })}>
            All
          </Button>
          {CALENDAR_SCOPES.map((s) => (
            <Button
              key={s}
              className={scopeFilter === s ? "rs-on" : undefined}
              onClick={() => setOptions({ scope: s })}
            >
              {SCOPE_LABELS[s]}
            </Button>
          ))}
        </div>
        <div className="rs-group">
          <span className="rs-group__label">Category</span>
          <Button className={catFilter === "all" ? "rs-on" : undefined} onClick={() => setOptions({ cat: null })}>
            All
          </Button>
          {CALENDAR_CATEGORIES.map((c) => (
            <Button
              key={c}
              className={catFilter === c ? "rs-on" : undefined}
              onClick={() => setOptions({ cat: c })}
            >
              {CAT_LABELS[c]}
            </Button>
          ))}
        </div>
      </div>

      {loading && items.length === 0 ? (
        <LoadingRows rows={6} />
      ) : (
        <table className="cal-grid" aria-label="Monthly event calendar">
          <thead>
            <tr>
              {WEEKDAYS.map((d) => (
                <th key={d} scope="col">
                  {d}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map((week, wi) => (
              <tr key={wi}>
                {week.map((cell) => {
                  const dayEvents = byDate.get(cell.date) ?? [];
                  const isToday = cell.date === today;
                  const isSelected = cell.date === selectedDate;
                  const cls = [
                    "cal-cell",
                    cell.inMonth ? "" : "cal-cell--out",
                    isToday ? "cal-cell--today" : "",
                    isSelected ? "cal-cell--selected" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");
                  const visible = dayEvents.slice(0, 3);
                  const hidden = dayEvents.length - visible.length;
                  return (
                    <td
                      key={cell.date}
                      className={cls}
                      onClick={() => setSelectedDate(cell.date)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSelectedDate(cell.date);
                        }
                      }}
                      tabIndex={0}
                      aria-selected={isSelected}
                    >
                      <div className="cal-cell__head">
                        <span className="cal-cell__num">{Number(cell.date.slice(8, 10))}</span>
                        {dayEvents.length > 0 && <span className="cal-cell__count">{dayEvents.length}</span>}
                      </div>
                      <div className="cal-chips">
                        {visible.map((ev) => (
                          <span key={ev.id} className={`cal-chip cal-chip--${ev.category}`} title={ev.title}>
                            {ev.symbol ? `${ev.symbol} ` : ""}
                            {ev.title}
                          </span>
                        ))}
                        {hidden > 0 && <span className="cal-more">+{hidden} more</span>}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="rs-card">
        <div className="rs-head">
          <h3 className="rs-card__title">
            {formatDay(selectedDate)}{" "}
            <span className="rs-muted">({countdownLabel(selectedDate, today)})</span>
          </h3>
          <span className="rs-head__sub">{selectedItems.length} event(s)</span>
        </div>
        {selectedItems.length === 0 ? (
          <EmptyState>No events scheduled for {formatDay(selectedDate)} with the active filters.</EmptyState>
        ) : (
          <DataTable
            label={`Events on ${selectedDate}`}
            columns={detailColumns}
            rows={selectedItems}
            rowKey={(r) => r.id}
            initialSort={{ key: "time", dir: "asc" }}
            exportCsv={`cal-${selectedDate}`}
          />
        )}
      </div>
    </div>
  );
}
