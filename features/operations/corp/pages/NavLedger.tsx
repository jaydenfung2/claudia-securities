import { useMemo, useState, type FormEvent } from "react";
import { api, errorText, useApi, usePortfolio } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import { formatDay, formatMoney, formatPct, todayUk } from "@shared/format";
import {
  Button,
  DataTable,
  DateField,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  NumberField,
  PriceChart,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import {
  ISO_DATE_RE,
  NON_NEGATIVE_DECIMAL_RE,
  POSITIVE_DECIMAL_RE,
  computeNavReturns,
  type NavEntryDto,
  type NavReturnRow,
} from "../corpMath";

const NAV_RANGES = ["1M", "3M", "6M", "YTD", "1Y", "ALL"] as const;
type NavRange = (typeof NAV_RANGES)[number];

function navCutoffDate(range: NavRange, anchorDate: string): string | null {
  if (range === "ALL") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(anchorDate);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (range === "YTD") return `${d.getUTCFullYear()}-01-01`;
  if (range === "1M") d.setUTCMonth(d.getUTCMonth() - 1);
  else if (range === "3M") d.setUTCMonth(d.getUTCMonth() - 3);
  else if (range === "6M") d.setUTCMonth(d.getUTCMonth() - 6);
  else if (range === "1Y") d.setUTCFullYear(d.getUTCFullYear() - 1);
  return d.toISOString().slice(0, 10);
}

export default function NavLedger() {
  const canTrade = useHasRole("pm");
  const { portfolio, error: pError, retry: pRetry } = usePortfolio();
  const navPath = portfolio ? `/api/corp/nav?portfolioId=${encodeURIComponent(portfolio.portfolioId)}` : null;
  const { data: navResp, updatedAt, error, reload } = useApi<{ nav: NavEntryDto[] }>(navPath);

  const [date, setDate] = useState(todayUk());
  const [navInput, setNavInput] = useState("");
  const [cashInput, setCashInput] = useState("");
  const [navRange, setNavRange] = useState<NavRange>("ALL");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);

  const rows = useMemo(() => computeNavReturns(navResp?.nav ?? []), [navResp]);
  const allChartPoints = useMemo(
    () =>
      [...rows]
        .reverse()
        .map((r) => ({ date: r.date, value: r.nav })),
    [rows],
  );
  const chartPoints = useMemo(() => {
    if (navRange === "ALL" || allChartPoints.length === 0) return allChartPoints;
    const cutoff = navCutoffDate(navRange, allChartPoints[allChartPoints.length - 1]!.date);
    if (!cutoff) return allChartPoints;
    const filtered = allChartPoints.filter((p) => p.date >= cutoff);
    return filtered.length > 0 ? filtered : allChartPoints.slice(-1);
  }, [allChartPoints, navRange]);
  const latest = rows[0] ?? null;

  useWindowStatus({ source: "corp-nav", rows: navResp ? rows.length : null, updatedAt });

  if (pError) return <ErrorState message="Could not load the portfolio." details={pError.message} onRetry={pRetry} />;
  if (!portfolio) return <LoadingRows />;

  const ccy = portfolio.baseCurrency;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const fail = (text: string) => setMessage({ kind: "error", text });
    const trimmedDate = date.trim();
    const trimmedNav = navInput.trim();
    const trimmedCash = cashInput.trim() === "" ? "0" : cashInput.trim();
    if (!ISO_DATE_RE.test(trimmedDate)) return fail("Use YYYY-MM-DD date format.");
    if (!POSITIVE_DECIMAL_RE.test(trimmedNav)) return fail("NAV must be a positive decimal string.");
    if (!NON_NEGATIVE_DECIMAL_RE.test(trimmedCash)) return fail("Cash must be a non-negative decimal string.");

    setBusy(true);
    setMessage(null);
    try {
      await api.put<{ entry: NavEntryDto }>("/api/corp/nav", {
        portfolioId: portfolio.portfolioId,
        date: trimmedDate,
        nav: trimmedNav,
        cash: trimmedCash,
      });
      setMessage({
        kind: "success",
        text: `Saved NAV snapshot for ${formatDay(trimmedDate)}: ${formatMoney(trimmedNav, ccy)} (cash ${formatMoney(trimmedCash, ccy)}).`,
      });
      setNavInput("");
      setCashInput("");
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const pctClass = (v: number | null): string | undefined => {
    if (v === null || v === 0) return undefined;
    return v > 0 ? "rs-up" : "rs-down";
  };

  const columns: Column<NavReturnRow>[] = [
    {
      key: "date",
      header: "Date",
      render: (r) => formatDay(r.date),
      sortValue: (r) => r.date,
      csvValue: (r) => r.date,
    },
    {
      key: "nav",
      header: `NAV (${ccy})`,
      numeric: true,
      render: (r) => formatMoney(r.nav, ccy),
      sortValue: (r) => r.nav,
      csvValue: (r) => r.nav,
    },
    {
      key: "cash",
      header: `Cash (${ccy})`,
      numeric: true,
      render: (r) => formatMoney(r.cash, ccy),
      sortValue: (r) => r.cash,
      csvValue: (r) => r.cash,
    },
    {
      key: "cashPct",
      header: "Cash %",
      numeric: true,
      render: (r) => formatPct(r.cashPct),
      sortValue: (r) => r.cashPct,
      csvValue: (r) => r.cashPct.toFixed(4),
    },
    {
      key: "dayReturnPct",
      header: "Day return",
      numeric: true,
      render: (r) =>
        r.dayReturnPct === null ? (
          <span className="rs-muted">—</span>
        ) : (
          <span className={pctClass(r.dayReturnPct)}>{formatPct(r.dayReturnPct, { signed: true })}</span>
        ),
      sortValue: (r) => r.dayReturnPct,
      csvValue: (r) => (r.dayReturnPct === null ? "" : r.dayReturnPct.toFixed(4)),
    },
    {
      key: "cumReturnPct",
      header: "Cum return",
      numeric: true,
      render: (r) =>
        r.cumReturnPct === null ? (
          <span className="rs-muted">—</span>
        ) : (
          <span className={pctClass(r.cumReturnPct)}>{formatPct(r.cumReturnPct, { signed: true })}</span>
        ),
      sortValue: (r) => r.cumReturnPct,
      csvValue: (r) => (r.cumReturnPct === null ? "" : r.cumReturnPct.toFixed(4)),
    },
  ];

  return (
    <div className="page">
      <div className="rs-strip">
        <div className="rs-cell">
          <span className="rs-cell__label">Latest NAV</span>
          <span className="rs-cell__value">{latest ? formatMoney(latest.nav, ccy) : "—"}</span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Latest cash</span>
          <span className="rs-cell__value">
            {latest ? `${formatMoney(latest.cash, ccy)} (${formatPct(latest.cashPct)})` : "—"}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Day return</span>
          <span className={`rs-cell__value ${pctClass(latest?.dayReturnPct ?? null) ?? ""}`}>
            {latest?.dayReturnPct != null ? formatPct(latest.dayReturnPct, { signed: true }) : "—"}
          </span>
        </div>
        <div className="rs-cell">
          <span className="rs-cell__label">Cum return</span>
          <span className={`rs-cell__value ${pctClass(latest?.cumReturnPct ?? null) ?? ""}`}>
            {latest?.cumReturnPct != null ? formatPct(latest.cumReturnPct, { signed: true }) : "—"}
          </span>
        </div>
      </div>

      {allChartPoints.length > 0 && (
        <div className="rs-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
            <h2 className="rs-card__title" style={{ margin: 0 }}>NAV history ({ccy} · {navRange})</h2>
            <div className="rs-group" role="group" aria-label="NAV history period">
              {NAV_RANGES.map((r) => (
                <Button key={r} className={navRange === r ? "rs-on" : ""} onClick={() => setNavRange(r)}>
                  {r}
                </Button>
              ))}
            </div>
          </div>
          <PriceChart
            ariaLabel={`Portfolio NAV history in ${ccy} (${navRange})`}
            series={[{ label: `NAV (${ccy})`, points: chartPoints, tone: "primary" }]}
            height={240}
            valueFormat={(v) => v.toLocaleString("en-GB", { maximumFractionDigits: 0 })}
          />
        </div>
      )}

      {canTrade ? (
        <form className="ui-form" onSubmit={(e) => void submit(e)} aria-label="Record NAV snapshot">
          <DateField label="Snapshot date" value={date} onChange={setDate} />
          <NumberField label={`NAV (${ccy})`} value={navInput} onChange={setNavInput} placeholder="e.g. 1250000" />
          <NumberField label={`Cash (${ccy})`} value={cashInput} onChange={setCashInput} placeholder="0" />
          <div className="ui-form-actions">
            <Button type="submit" primary disabled={busy}>
              Save snapshot
            </Button>
          </div>
          <FormMessage kind={message?.kind ?? "info"}>{message?.text ?? ""}</FormMessage>
        </form>
      ) : (
        <p className="rs-note">{noPermissionText("pm")}</p>
      )}

      <h2 className="page__subheading">NAV ledger</h2>
      {error && !navResp ? (
        <ErrorState message="Could not load NAV history." details={error.message} onRetry={reload} />
      ) : !navResp ? (
        <LoadingRows rows={4} />
      ) : rows.length === 0 ? (
        <EmptyState>No NAV snapshots recorded yet.</EmptyState>
      ) : (
        <DataTable
          label="NAV ledger"
          columns={columns}
          rows={rows}
          rowKey={(r) => r.date}
          initialSort={{ key: "date", dir: "desc" }}
          exportCsv="corp-nav"
        />
      )}
    </div>
  );
}
