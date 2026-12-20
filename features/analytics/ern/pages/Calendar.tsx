import { useEffect, useMemo, useState } from "react";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { todayUk } from "@shared/format";
import {
  Button,
  DataTable,
  DateField,
  EmptyState,
  ErrorState,
  LoadingRows,
  TextField,
  useSetActiveTicker,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import { fetchEarningsCalendar } from "../ernData";
import type { EarningsCalendarRow } from "../types";

type SessionFilter = "ALL" | "BMO" | "AMC" | "TBD";

function shiftIsoDate(iso: string, deltaDays: number): string {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : todayUk();
  const d = new Date(`${base}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function nextTradingWeekday(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const day = d.getUTCDay();
  if (day === 6) d.setUTCDate(d.getUTCDate() + 2);
  else if (day === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function fmtEps(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "n/a";
  return `${v < 0 ? "-" : ""}$${Math.abs(v).toFixed(2)}`;
}

export default function Calendar({ options }: FeaturePageProps) {
  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();
  const setActiveTicker = useSetActiveTicker();

  const initialDate =
    options["date"] && /^\d{4}-\d{2}-\d{2}$/.test(options["date"])
      ? options["date"]
      : nextTradingWeekday(todayUk());
  const [date, setDate] = useState(initialDate);
  const [session, setSession] = useState<SessionFilter>("ALL");
  const [filter, setFilter] = useState("");
  const [rows, setRows] = useState<EarningsCalendarRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (options["date"] && /^\d{4}-\d{2}-\d{2}$/.test(options["date"])) {
      setDate(options["date"]);
    }
  }, [options]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchEarningsCalendar(date)
      .then((items) => {
        if (cancelled) return;
        setRows(items);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Could not load earnings calendar.");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [date, reloadTick]);

  const counts = useMemo(() => {
    let bmo = 0;
    let amc = 0;
    let tbd = 0;
    for (const r of rows) {
      if (r.time === "BMO") bmo += 1;
      else if (r.time === "AMC") amc += 1;
      else tbd += 1;
    }
    return { total: rows.length, bmo, amc, tbd };
  }, [rows]);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return rows.filter((r) => {
      if (session !== "ALL" && r.time !== session) return false;
      if (q && !r.symbol.toLowerCase().includes(q) && !r.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rows, session, filter]);

  useWindowStatus({
    source: `Nasdaq earnings calendar (${date})`,
    rows: visible.length,
    updatedAt: null,
    stale: false,
  });

  const changeDate = (next: string) => {
    const cleaned = /^\d{4}-\d{2}-\d{2}$/.test(next) ? next : todayUk();
    setDate(cleaned);
    setOptions({ date: cleaned });
  };

  const cols: Column<EarningsCalendarRow>[] = [
    {
      key: "symbol",
      header: "Ticker",
      sortValue: (r) => r.symbol,
      render: (r) => (
        <button
          type="button"
          className="rs-link"
          onClick={() => {
            setActiveTicker(r.symbol);
            setSubpage("");
          }}
        >
          <strong>{r.symbol}</strong>
        </button>
      ),
    },
    { key: "name", header: "Company", sortValue: (r) => r.name, render: (r) => r.name },
    {
      key: "time",
      header: "Session",
      sortValue: (r) => r.time,
      render: (r) => (
        <span className={r.time === "BMO" ? "rs-tag rs-tag--accent" : r.time === "AMC" ? "rs-tag rs-tag--up" : "rs-tag"}>
          {r.time}
        </span>
      ),
    },
    { key: "qtr", header: "Fiscal Qtr", sortValue: (r) => r.fiscalQuarterEnding, render: (r) => r.fiscalQuarterEnding ?? "n/a" },
    { key: "mcap", header: "Mkt Cap", numeric: true, sortValue: (r) => r.marketCap, render: (r) => r.marketCap ?? "n/a" },
    { key: "est", header: "EPS Est", numeric: true, sortValue: (r) => r.epsForecast, render: (r) => fmtEps(r.epsForecast) },
    { key: "ests", header: "# Est", numeric: true, sortValue: (r) => r.numEstimates, render: (r) => r.numEstimates ?? "n/a" },
    { key: "ly", header: "Last Yr EPS", numeric: true, sortValue: (r) => r.lastYearEps, render: (r) => fmtEps(r.lastYearEps) },
    { key: "lydt", header: "Last Rpt", sortValue: (r) => r.lastYearRptDt, render: (r) => r.lastYearRptDt ?? "n/a" },
  ];

  return (
    <div className="page">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Earnings Calendar — {date}</h2>
          <span className="rs-head__sub">Click any ticker to open EPS surprise history and post-earnings drift.</span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>History</Button>
          <Button onClick={() => setSubpage("QUAL")}>Quality</Button>
        </div>
      </div>

      <div className="rs-controls">
        <DateField label="Date" value={date} onChange={changeDate} />
        <Button onClick={() => changeDate(shiftIsoDate(date, -1))}>Prev Day</Button>
        <Button onClick={() => changeDate(todayUk())}>Today</Button>
        <Button onClick={() => changeDate(shiftIsoDate(date, 1))}>Next Day</Button>
        <TextField label="Filter" value={filter} onChange={setFilter} placeholder="Ticker or company" />
        <div className="rs-group" role="group" aria-label="Session filter">
          <span className="rs-group__label">Session</span>
          {(["ALL", "BMO", "AMC", "TBD"] as SessionFilter[]).map((s) => (
            <Button key={s} className={session === s ? "rs-on" : ""} onClick={() => setSession(s)}>
              {s}
            </Button>
          ))}
        </div>
      </div>

      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Total</span>
          <span className="rs-cell__value">{counts.total}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">BMO</span>
          <span className="rs-cell__value">{counts.bmo}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">AMC</span>
          <span className="rs-cell__value">{counts.amc}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">TBD</span>
          <span className="rs-cell__value">{counts.tbd}</span>
        </div>
      </div>

      {loading ? (
        <LoadingRows rows={8} />
      ) : error ? (
        <ErrorState message="Could not load earnings calendar." details={error} onRetry={() => setReloadTick((n) => n + 1)} />
      ) : visible.length === 0 ? (
        <EmptyState>No earnings releases scheduled for {date} matching the current filter.</EmptyState>
      ) : (
        <DataTable
          label={`Earnings calendar for ${date}`}
          columns={cols}
          rows={visible}
          rowKey={(r) => `${r.symbol}-${r.time}-${r.fiscalQuarterEnding ?? ""}`}
          exportCsv={`ern-calendar-${date}`}
        />
      )}
    </div>
  );
}
