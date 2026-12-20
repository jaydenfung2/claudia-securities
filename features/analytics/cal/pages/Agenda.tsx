import { useMemo } from "react";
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
import { addDaysIso, countdownLabel, filterCalendarItems } from "../calEngine";
import {
  CALENDAR_CATEGORIES,
  CALENDAR_SCOPES,
  type CalendarCategory,
  type CalendarItem,
  type CalendarScope,
} from "../types";
import { useCalendarData } from "../useCalendarData";
import "../cal.css";

const DAY_WINDOWS = [7, 30, 90] as const;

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

function parseDays(raw: string | undefined): number {
  const n = Number(raw);
  if (Number.isFinite(n) && n >= 1 && n <= 365) return Math.floor(n);
  return 30;
}

export default function Agenda({ ticker, options }: FeaturePageProps) {
  const today = todayUk();
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();

  const days = parseDays(options["days"]);
  const toDate = addDaysIso(today, days);

  const scopeOpt = options["scope"]?.toLowerCase();
  const scopeFilter: CalendarScope | "all" =
    scopeOpt && (CALENDAR_SCOPES as readonly string[]).includes(scopeOpt) ? (scopeOpt as CalendarScope) : "all";

  const catOpt = options["cat"]?.toLowerCase();
  const catFilter: CalendarCategory | "all" =
    catOpt && (CALENDAR_CATEGORIES as readonly string[]).includes(catOpt) ? (catOpt as CalendarCategory) : "all";

  const { items, loading, updatedAt, sourcesLoaded, reload } = useCalendarData(today, Math.min(days, 7));

  const rows = useMemo(
    () =>
      filterCalendarItems(items, {
        scope: scopeFilter,
        category: catFilter,
        symbol: ticker,
        includeMacroWithSymbol: true,
        fromDate: today,
        toDate,
      }),
    [items, scopeFilter, catFilter, ticker, today, toDate],
  );

  useWindowStatus({
    source: `Sources: ${sourcesLoaded.join(", ")}`,
    rows: rows.length,
    updatedAt,
    stale: false,
  });

  const cols: Column<CalendarItem>[] = [
    {
      key: "countdown",
      header: "When",
      width: "86px",
      render: (r) => {
        const label = countdownLabel(r.eventDate, today);
        const cls =
          label === "Today"
            ? "cal-badge cal-badge--today"
            : label === "Tomorrow"
              ? "cal-badge cal-badge--soon"
              : "cal-badge";
        return <span className={cls}>{label}</span>;
      },
      sortValue: (r) => r.eventDate,
      csvValue: (r) => countdownLabel(r.eventDate, today),
    },
    {
      key: "date",
      header: "Date",
      width: "100px",
      render: (r) => formatDay(r.eventDate),
      sortValue: (r) => r.eventDate,
      csvValue: (r) => r.eventDate,
    },
    {
      key: "time",
      header: "Time",
      width: "80px",
      render: (r) => r.timeUk ?? <span className="rs-muted">TBD</span>,
      sortValue: (r) => r.timeUk ?? "99:99",
      csvValue: (r) => r.timeUk ?? "",
    },
    {
      key: "cat",
      header: "Category",
      width: "96px",
      render: (r) => <span className="cal-badge">{CAT_LABELS[r.category]}</span>,
      sortValue: (r) => r.category,
      csvValue: (r) => r.category,
    },
    {
      key: "scope",
      header: "Scope",
      width: "86px",
      render: (r) => <span className={`cal-badge cal-badge--${r.scope}`}>{SCOPE_LABELS[r.scope]}</span>,
      sortValue: (r) => r.scope,
      csvValue: (r) => r.scope,
    },
    {
      key: "impact",
      header: "Impact",
      width: "74px",
      render: (r) => <span className={`cal-badge cal-badge--${r.impact}`}>{r.impact}</span>,
      sortValue: (r) => r.impact,
      csvValue: (r) => r.impact,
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
      csvValue: (r) => r.symbol ?? "",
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
      csvValue: (r) => r.title,
    },
    {
      key: "note",
      header: "Notes",
      render: (r) => r.note ?? <span className="rs-muted">—</span>,
      csvValue: (r) => r.note ?? "",
    },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Upcoming Agenda ({days}d)</h2>
        <div className="rs-actions">
          <Button onClick={reload}>Refresh</Button>
          <Button onClick={() => setSubpage("")}>Calendar</Button>
          <Button onClick={() => setSubpage("CUSTOM")}>Custom Events</Button>
        </div>
      </div>

      <div className="cal-filters">
        <div className="rs-group">
          <span className="rs-group__label">Horizon</span>
          {DAY_WINDOWS.map((w) => (
            <Button
              key={w}
              className={days === w ? "rs-on" : undefined}
              onClick={() => setOptions({ days: String(w) })}
            >
              {w}d
            </Button>
          ))}
        </div>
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
      ) : rows.length === 0 ? (
        <EmptyState>
          No events found from {formatDay(today)} to {formatDay(toDate)} with the active filters.
        </EmptyState>
      ) : (
        <DataTable
          label="Upcoming event agenda"
          columns={cols}
          rows={rows}
          rowKey={(r) => r.id}
          initialSort={{ key: "date", dir: "asc" }}
          exportCsv={`cal-agenda-${days}d`}
        />
      )}
    </div>
  );
}
