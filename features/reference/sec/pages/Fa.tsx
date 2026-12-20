import { useEffect, useMemo, useState } from "react";
import {
  priceKeyOf,
  useApi,
  type FaPeriod,
  type FilingTableEntry,
  type FilingTableResponse,
  type FundamentalsResponse,
  type Listing,
  type ReportedRow,
  type ReportedStatement,
  type ReportedStatementsResponse,
} from "@shared/api";
import { downloadXlsx, type XlsxSheet } from "@shared/export/xlsx";
import { formatDay } from "@shared/format";
import { usePrices } from "@shared/market";
import { Button, DataTable, EmptyState, ErrorState, LoadingRows, useSetOptions, useWindowStatus, type Column } from "@shared/ui";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { dec } from "../calc";
import {
  ANNUAL_PERIOD_OPTIONS,
  buildFaAllSheets,
  buildRatioXlsxSheet,
  buildReportedXlsxSheet,
  buildStandardXlsxSheet,
  currenciesMatch,
  faExportFilename,
  filterCatalogEntries,
  filterReportedRows,
  fmtCap,
  fmtMultiple,
  fmtPct,
  fmtValue,
  QUARTERLY_PERIOD_OPTIONS,
  ratiosFor,
  RATIO_ROWS,
  sliceByPeriod,
  sliceReportedStatement,
  statementRows,
  SUM_ROWS,
  ttmOf,
  valuationOf,
  VIEWS,
  type FaMode,
  type FaView,
  type PeriodCount,
  type Row,
  type Vals,
} from "../fa";
import { ListingGate } from "./ListingGate";

const DERIVED_TITLE = "Derived as full year minus first nine months";
const STD_CAPABLE_VIEWS: ReadonlySet<FaView> = new Set(["IS", "BS", "CF"]);
const REPORTED_STMT_VIEWS: ReadonlySet<FaView> = new Set(["IS", "BS", "CF", "EQ"]);

/** Reads the window options, falling back to the defaults for anything invalid. */
export function readFaOptions(o: Record<string, string>) {
  const view = VIEWS.find((v) => v === (o["view"] ?? "").toUpperCase()) ?? "SUM";
  const period = (o["period"] ?? "").toUpperCase() === "Q" ? "Q" : "A";
  const rawYears = (o["years"] ?? "").trim().toUpperCase();
  const years = rawYears === "10" ? 10 : 5;
  const rawPeriods = (o["periods"] ?? "").trim().toUpperCase();
  const allowed: readonly PeriodCount[] = period === "Q" ? QUARTERLY_PERIOD_OPTIONS : ANNUAL_PERIOD_OPTIONS;
  let periods: PeriodCount;
  const matched = allowed.find((p) => p === rawPeriods);
  if (matched) {
    periods = matched;
  } else if (period === "Q") {
    periods = "12";
  } else if (rawYears === "3" || rawYears === "10" || rawYears === "ALL") {
    periods = rawYears;
  } else {
    periods = "5";
  }
  const rawMode = (o["mode"] ?? "").toLowerCase();
  const mode: FaMode = rawMode === "std" ? "std" : "reported";
  return { view, period, years, periods, mode } as const;
}

/** The message for a response that has no usable data, or null when there is data to show. */
export function noDataMessage(r: FundamentalsResponse): string | null {
  if (r.reason === "not_us") return "Financials are for US filers only for now.";
  if (r.reason === "no_filer") return "No SEC filer found for this ticker.";
  if (r.annual.length === 0 && r.quarterly.length === 0) {
    return r.reason === "sec_error" ? "Could not reach the SEC. Try again later." : "No company financials for this security.";
  }
  return null;
}

function noStatementsMessage(r: ReportedStatementsResponse): string | null {
  if (r.reason === "not_us") return "Financials are for US filers only for now.";
  if (r.reason === "no_filer") return "No SEC filer found for this ticker.";
  if (r.filings.length === 0 && r.catalog.length === 0) {
    return r.reason === "sec_error" ? "Could not reach the SEC. Try again later." : "No as-reported statements available for this security.";
  }
  return null;
}

interface Cell {
  label: string;
  values: Vals;
  derived: string[];
  ttm?: boolean;
}

type TableRow = { key: string; label: string; tag?: string; cells: (string | { text: string; derived: boolean })[] };

function Toggle<T extends string>({ label, value, items, onPick }: { label: string; value: T; items: { v: T; text: string }[]; onPick: (v: T) => void }) {
  return (
    <div className="sec-group" role="group" aria-label={label}>
      <span className="sec-group__label">{label}</span>
      {items.map((i) => (
        <Button key={i.v} className={i.v === value ? "sec-on" : ""} aria-pressed={i.v === value} onClick={() => onPick(i.v)}>
          {i.text}
        </Button>
      ))}
    </div>
  );
}

function Valuation({ listing, r }: { listing: Listing; r: FundamentalsResponse }) {
  const key = priceKeyOf(listing);
  const prices = usePrices([key]);
  const quote = prices.quotes[key];
  const price = quote && currenciesMatch(quote.currency, r.currency) ? (dec(quote.price) ? Number(quote.price) : null) : null;
  const v = valuationOf(r, price);
  const cells: [string, string][] = [
    ["Price", price === null ? "n/a" : `${price.toFixed(2)} ${quote?.currency ?? ""}`.trim()],
    ["Market cap", fmtCap(v.marketCap)],
    ["P/E", fmtMultiple(v.pe)],
    ["P/B", fmtMultiple(v.pb)],
    ["EV/Sales", fmtMultiple(v.evSales)],
    ["Dividend yield", fmtPct(v.dividendYield)],
    ["FCF yield", fmtPct(v.fcfYield)],
  ];
  return (
    <div className="sec-strip" aria-label="Valuation">
      {cells.map(([l, t]) => (
        <div key={l} className="sec-cell">
          <span className="sec-cell__label">{l}</span>
          <span className="sec-cell__value">{t}</span>
        </div>
      ))}
    </div>
  );
}

function buildRows(rows: Row[], cells: Cell[], tags: FundamentalsResponse["tags"]): TableRow[] {
  return rows.map((row) => ({
    key: row.id,
    label: row.label,
    ...(row.line && tags[row.line] ? { tag: tags[row.line] as string } : {}),
    cells: cells.map((c) => {
      const text = fmtValue(row.get(c.values), row.fmt);
      return row.line && c.derived.includes(row.line) ? { text, derived: true } : text;
    }),
  }));
}

function ReportedStatementTable({
  listing,
  statement,
  filter,
  onFilter,
  sourceNote,
}: {
  listing: Listing;
  statement: ReportedStatement;
  filter: string;
  onFilter: (v: string) => void;
  sourceNote?: string | null;
}) {
  const rows = useMemo(() => filterReportedRows(statement.rows, filter), [statement.rows, filter]);

  const columns: Column<ReportedRow>[] = useMemo(() => {
    const labelCol: Column<ReportedRow> = {
      key: "line",
      header: "Line item",
      render: (row) => {
        const cls = [
          row.isAbstract ? "sec-row-abstract" : "",
          row.isTotal ? "sec-row-total" : "",
          row.level > 0 ? `sec-row-indent-${Math.min(5, row.level)}` : "",
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <span className={cls || undefined} title={row.tag ?? undefined}>
            {row.label}
            {row.isCustom && (
              <span className="sec-custom-badge" title={row.tag ? `Custom extension: ${row.tag}` : "Custom extension tag"}>
                custom
              </span>
            )}
          </span>
        );
      },
    };
    const dataCols: Column<ReportedRow>[] = statement.columns.map((col, i) => ({
      key: `rc${i}`,
      header: col.label,
      numeric: true,
      render: (row) => {
        const raw = row.display[i] ?? "";
        const cls = row.isAbstract ? "sec-row-abstract" : row.isTotal ? "sec-row-total" : "";
        if (!raw) {
          return row.isAbstract ? null : <span className="muted">—</span>;
        }
        return <span className={cls || undefined}>{raw}</span>;
      },
    }));
    return [labelCol, ...dataCols];
  }, [statement.columns]);

  return (
    <>
      <div className="sec-unit-banner">
        <span>
          <strong>{statement.title || "As-reported statement"}</strong>
          {statement.unitNote ? ` — ${statement.unitNote}` : ""}
          {statement.isIfrs ? " (IFRS)" : ""}
          {sourceNote ? ` · ${sourceNote}` : ""}
        </span>
        <input
          type="text"
          className="sec-filter"
          aria-label="Filter line items"
          placeholder="Filter line items or tags..."
          value={filter}
          onChange={(e) => onFilter(e.target.value)}
        />
      </div>
      {rows.length === 0 ? (
        <EmptyState>No line items match “{filter}”.</EmptyState>
      ) : (
        <DataTable
          label={`${statement.title || "As-reported financials"} for ${listing.symbol}`}
          columns={columns}
          rows={rows}
          rowKey={(row) => row.key}
        />
      )}
    </>
  );
}

function NotesBrowser({
  listing,
  stmts,
  onActiveTable,
}: {
  listing: Listing;
  stmts: ReportedStatementsResponse;
  onActiveTable?: (state: { statement: ReportedStatement; entry: FilingTableEntry } | null) => void;
}) {
  const [search, setSearch] = useState("");
  const [lineFilter, setLineFilter] = useState("");
  const [picked, setPicked] = useState<FilingTableEntry | null>(null);
  const latestAcc = stmts.filings[0]?.accession ?? null;

  const filtered = useMemo(() => filterCatalogEntries(stmts.catalog, search), [stmts.catalog, search]);
  const grouped = useMemo(() => {
    const map = new Map<string, FilingTableEntry[]>();
    for (const e of filtered) {
      const cat = e.menuCategory || "Other";
      const list = map.get(cat) ?? [];
      list.push(e);
      map.set(cat, list);
    }
    return [...map.entries()];
  }, [filtered]);

  const activeEntry = picked ?? filtered[0] ?? null;
  const tableUrl =
    latestAcc && activeEntry
      ? `/api/fundamentals/${encodeURIComponent(listing.listingId)}/filing-table?accession=${encodeURIComponent(latestAcc)}&report=${encodeURIComponent(activeEntry.htmlFile)}`
      : null;
  const tableApi = useApi<FilingTableResponse>(tableUrl);

  useEffect(() => {
    if (!onActiveTable) return;
    if (tableApi.data?.statement && activeEntry) {
      onActiveTable({ statement: tableApi.data.statement, entry: activeEntry });
    } else {
      onActiveTable(null);
    }
  }, [onActiveTable, tableApi.data, activeEntry]);

  if (!latestAcc || stmts.catalog.length === 0) {
    return <EmptyState>No filing report catalog available for this security.</EmptyState>;
  }

  return (
    <div className="sec-notes-layout">
      <div className="sec-notes-picker" aria-label="Filing report picker">
        <div className="sec-notes-search">
          <input
            type="text"
            className="sec-filter"
            aria-label="Search filing reports"
            placeholder="Search notes, tables, details..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="sec-notes-list" role="list">
          {grouped.length === 0 ? (
            <p className="sec-note" style={{ padding: "8px" }}>No reports match “{search}”.</p>
          ) : (
            grouped.map(([cat, items]) => (
              <div key={cat}>
                <div className="sec-notes-group">{cat}</div>
                {items.map((item) => {
                  const isOn = activeEntry?.htmlFile === item.htmlFile;
                  return (
                    <button
                      key={item.htmlFile}
                      type="button"
                      className={`sec-notes-item${isOn ? " sec-notes-item--on" : ""}`}
                      aria-pressed={isOn}
                      onClick={() => {
                        setPicked(item);
                        setLineFilter("");
                      }}
                    >
                      <span>{item.shortName || item.longName}</span>
                      <span className="sec-notes-file">{item.htmlFile}</span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>

      <div className="sec-notes-main">
        {!activeEntry ? (
          <EmptyState>Select a report table from the filing catalog.</EmptyState>
        ) : tableApi.loading && !tableApi.data ? (
          <LoadingRows rows={8} />
        ) : tableApi.error && !tableApi.data ? (
          <ErrorState message="Could not load the filing table." details={tableApi.error.message} onRetry={tableApi.reload} />
        ) : tableApi.data?.reason === "sec_error" ? (
          <EmptyState>Could not reach the SEC. Try again later.</EmptyState>
        ) : tableApi.data?.reason === "not_found" || !tableApi.data?.statement ? (
          <EmptyState>Report table not found in filing {latestAcc}.</EmptyState>
        ) : (
          <ReportedStatementTable
            listing={listing}
            statement={tableApi.data.statement}
            filter={lineFilter}
            onFilter={setLineFilter}
            sourceNote={`${stmts.filings[0]?.form ?? "Filing"} ${activeEntry.htmlFile}`}
          />
        )}
      </div>
    </div>
  );
}

function FaBody({ listing, options }: { listing: Listing; options: Record<string, string> }) {
  const opt = readFaOptions(options);
  const setOptions = useSetOptions();
  const [lineFilter, setLineFilter] = useState("");
  const [activeNote, setActiveNote] = useState<{ statement: ReportedStatement; entry: FilingTableEntry } | null>(null);

  const isNotes = opt.view === "NOTES";
  const effectiveMode: FaMode = opt.view === "EQ" ? "reported" : STD_CAPABLE_VIEWS.has(opt.view) ? opt.mode : "std";
  const wantReported = isNotes || (REPORTED_STMT_VIEWS.has(opt.view) && effectiveMode === "reported");

  const fa = useApi<FundamentalsResponse>(`/api/fundamentals/${encodeURIComponent(listing.listingId)}`);
  const stmtsUrl = wantReported
    ? `/api/fundamentals/${encodeURIComponent(listing.listingId)}/statements?period=${opt.period}&periods=${opt.periods}`
    : null;
  const stmtsApi = useApi<ReportedStatementsResponse>(stmtsUrl);

  const r = fa.data;
  const stmts = stmtsApi.data;
  const latest = r?.latestFiling ?? null;

  useWindowStatus({
    source: latest ? `SEC filings, latest ${latest.form} filed ${formatDay(latest.filed)}` : "SEC filings",
    rows: null,
    updatedAt: wantReported ? (stmtsApi.updatedAt ?? r?.builtAt ?? null) : (r?.builtAt ?? null),
    stale: wantReported ? (stmts?.stale ?? false) : (r?.stale ?? false),
  });

  const series: FaPeriod[] = useMemo(() => (r ? (opt.period === "Q" ? r.quarterly : r.annual) : []), [r, opt.period]);
  const shown = useMemo(() => sliceByPeriod(series, opt.periods), [series, opt.periods]);

  const rawReportedStmt = wantReported && !isNotes ? (stmts?.statements[opt.view as "IS" | "BS" | "CF" | "EQ"] ?? null) : null;
  const slicedReportedStmt = useMemo(
    () => (rawReportedStmt ? sliceReportedStatement(rawReportedStmt, opt.periods) : null),
    [rawReportedStmt, opt.periods],
  );

  const activeSheet: XlsxSheet | null = useMemo(() => {
    if (isNotes) {
      if (!activeNote) return null;
      return buildReportedXlsxSheet(
        activeNote.entry.shortName || "Notes",
        activeNote.statement,
        `${stmts?.filings[0]?.form ?? "Filing"} ${activeNote.entry.htmlFile}`,
      );
    }
    if (wantReported) {
      return slicedReportedStmt ? buildReportedXlsxSheet(opt.view, slicedReportedStmt) : null;
    }
    if (!r || shown.length === 0) return null;
    if (opt.view === "RATIO") return buildRatioXlsxSheet("Ratios", r, series, shown, opt.period);
    return buildStandardXlsxSheet(opt.view, opt.view as "SUM" | "IS" | "BS" | "CF", r, shown, opt.period);
  }, [isNotes, activeNote, stmts, wantReported, slicedReportedStmt, opt.view, opt.period, r, series, shown]);

  const allSheets = useMemo(
    () => buildFaAllSheets({ r: r ?? null, stmts: stmts ?? null, period: opt.period, periods: opt.periods }),
    [r, stmts, opt.period, opt.periods],
  );

  const periodItems = (opt.period === "Q" ? QUARTERLY_PERIOD_OPTIONS : ANNUAL_PERIOD_OPTIONS).map((v) => ({
    v,
    text: v === "ALL" ? "All" : v,
  }));

  const controls = (
    <div className="sec-controls">
      <Toggle<FaView> label="View" value={opt.view} items={VIEWS.map((v) => ({ v, text: v }))} onPick={(v) => setOptions({ view: v })} />
      {STD_CAPABLE_VIEWS.has(opt.view) && (
        <Toggle<FaMode>
          label="Mode"
          value={effectiveMode}
          items={[{ v: "reported", text: "Reported" }, { v: "std", text: "Standard" }]}
          onPick={(v) => setOptions({ mode: v })}
        />
      )}
      {!isNotes && (
        <Toggle label="Period" value={opt.period} items={[{ v: "A", text: "Annual" }, { v: "Q", text: "Quarterly" }]} onPick={(v) => setOptions({ period: v })} />
      )}
      {!isNotes && (
        <Toggle<PeriodCount> label="Periods" value={opt.periods} items={periodItems} onPick={(v) => setOptions({ periods: v })} />
      )}
      <div className="sec-group" role="group" aria-label="Export">
        <Button
          disabled={!activeSheet}
          onClick={() => {
            if (!activeSheet) return;
            downloadXlsx(faExportFilename(listing.symbol, opt.view, opt.period), [activeSheet]);
          }}
        >
          Export Excel
        </Button>
        <Button
          disabled={allSheets.length === 0}
          onClick={() => {
            if (allSheets.length === 0) return;
            downloadXlsx(faExportFilename(listing.symbol, "ALL", opt.period), allSheets);
          }}
        >
          Export All (.xlsx)
        </Button>
      </div>
    </div>
  );

  let body;
  const stdMessage = r ? noDataMessage(r) : null;

  if (wantReported) {
    const rptMsg = stmts ? noStatementsMessage(stmts) : null;
    if (stmtsApi.loading && !stmts) body = <LoadingRows rows={8} />;
    else if (stmtsApi.error && !stmts) {
      body = <ErrorState message="Could not load the as-reported statements." details={stmtsApi.error.message} onRetry={stmtsApi.reload} />;
    } else if (!stmts) body = <LoadingRows rows={8} />;
    else if (rptMsg) body = <EmptyState>{rptMsg}</EmptyState>;
    else if (isNotes) {
      body = <NotesBrowser listing={listing} stmts={stmts} onActiveTable={setActiveNote} />;
    } else {
      const kind = opt.view as "IS" | "BS" | "CF" | "EQ";
      if (!slicedReportedStmt) {
        body = (
          <EmptyState>
            No as-reported {kind} statement found in the latest {opt.period === "Q" ? "quarterly" : "annual"} filings.
          </EmptyState>
        );
      } else {
        const newestFiling = stmts.filings[0];
        const sourceNote = newestFiling ? `${stmts.filings.length} filing${stmts.filings.length === 1 ? "" : "s"}, latest ${newestFiling.form} filed ${formatDay(newestFiling.filed)}` : null;
        body = (
          <ReportedStatementTable
            listing={listing}
            statement={slicedReportedStmt}
            filter={lineFilter}
            onFilter={setLineFilter}
            sourceNote={sourceNote}
          />
        );
      }
    }
  } else {
    if (fa.loading && !r) body = <LoadingRows rows={8} />;
    else if (fa.error && !r) body = <ErrorState message="Could not load the financials." details={fa.error.message} onRetry={fa.reload} />;
    else if (!r) body = <LoadingRows rows={8} />;
    else if (stdMessage) body = <EmptyState>{stdMessage}</EmptyState>;
    else if (shown.length === 0) {
      body = <EmptyState>{opt.period === "Q" ? "Annual only. This company has no quarterly figures." : "No annual figures yet."}</EmptyState>;
    } else {
      const cells: Cell[] = shown.map((p) => ({ label: p.label, values: p.values, derived: p.derived ?? [] }));
      let table: TableRow[];
      if (opt.view === "RATIO") {
        const lag = opt.period === "Q" ? 4 : 1;
        const cols = ratiosFor(series, lag).slice(-shown.length);
        table = RATIO_ROWS.map((label, i) => ({ key: label, label, cells: cols.map((c) => fmtPct(c.values[i] ?? null)) }));
      } else {
        const ttm = opt.view === "SUM" && opt.period === "A" ? ttmOf(r.quarterly) : null;
        if (ttm) cells.push({ label: "TTM", values: ttm, derived: [], ttm: true });
        const rows = opt.view === "SUM" ? SUM_ROWS : statementRows(opt.view as "IS" | "BS" | "CF");
        table = buildRows(rows, cells, r.tags);
      }
      const labels = opt.view === "RATIO" ? shown.map((p) => p.label) : cells.map((c) => c.label);
      const columns: Column<TableRow>[] = [
        {
          key: "line",
          header: "Line",
          render: (row) => <span title={row.tag ?? undefined}>{row.label}</span>,
        },
        ...labels.map((label, i): Column<TableRow> => ({
          key: `c${i}`,
          header: label,
          numeric: true,
          render: (row) => {
            const c = row.cells[i];
            if (c === undefined) return null;
            if (typeof c === "string") return c === "n/a" ? <span className="muted">n/a</span> : c;
            return (
              <span title={DERIVED_TITLE}>
                {c.text}
                <sup className="sec-derived" aria-label="Derived">*</sup>
              </span>
            );
          },
        })),
      ];
      const currency = r.currency ?? "USD";
      body = (
        <>
          {opt.view === "RATIO" ? null : (
            <p className="sec-note">
              {currency} in millions, per share values in {currency}. {opt.period === "A" ? "TTM is the last four quarters." : ""}
            </p>
          )}
          <DataTable label={`Financials for ${listing.symbol}`} columns={columns} rows={table} rowKey={(row) => row.key} />
          {r.annual.length > 0 && r.quarterly.length === 0 && <p className="sec-note">Annual only.</p>}
        </>
      );
    }
  }

  return (
    <div className="page">
      <h2 className="page__subheading">{r?.entityName ?? stmts?.entityName ?? listing.name} financials</h2>
      {controls}
      {r && !stdMessage && <Valuation listing={listing} r={r} />}
      {body}
      {!wantReported && r?.stale && !stdMessage && <p className="sec-note">Showing an older copy of the filings data.</p>}
      {!wantReported && r?.reason === "sec_error" && !stdMessage && <p className="sec-note">Could not reach the SEC. Showing the last copy we have.</p>}
      {wantReported && stmts?.stale && stmts.filings.length > 0 && (
        <p className="sec-note">Some older filings could not be loaded. Showing available periods.</p>
      )}
    </div>
  );
}

export default function Fa({ ticker, options }: FeaturePageProps) {
  return (
    <ListingGate ticker={ticker} usage="SEC <SYMBOL> FA">
      {(listing) => <FaBody listing={listing} options={options} />}
    </ListingGate>
  );
}
