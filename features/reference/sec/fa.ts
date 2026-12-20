import {
  FA_KIND,
  FA_LINES,
  FA_STATEMENT,
  type FaLine,
  type FaPeriod,
  type FilingTableEntry,
  type FundamentalsResponse,
  type ReportedRow,
  type ReportedStatement,
  type ReportedStatementsResponse,
} from "@shared/api";
import type { XlsxCell, XlsxRow, XlsxSheet } from "@shared/export/xlsx";

const MINUS = "−";

export type Vals = Partial<Record<FaLine, number | null>>;
export type FaView = "SUM" | "IS" | "BS" | "CF" | "EQ" | "NOTES" | "RATIO";
export const VIEWS: FaView[] = ["SUM", "IS", "BS", "CF", "EQ", "NOTES", "RATIO"];
export type FaMode = "reported" | "std";
export const ANNUAL_PERIOD_OPTIONS = ["3", "5", "10", "ALL"] as const;
export const QUARTERLY_PERIOD_OPTIONS = ["4", "8", "12", "16", "ALL"] as const;
export type AnnualPeriodCount = (typeof ANNUAL_PERIOD_OPTIONS)[number];
export type QuarterlyPeriodCount = (typeof QUARTERLY_PERIOD_OPTIONS)[number];
export type PeriodCount = AnnualPeriodCount | QuarterlyPeriodCount;

/** Keeps the most recent `periods` items (or all items when `ALL`). */
export function sliceByPeriod<T>(items: T[], periods: PeriodCount): T[] {
  if (periods === "ALL") return items;
  const n = Number(periods);
  return Number.isFinite(n) && n > 0 ? items.slice(-n) : items;
}

/** Slices an as-reported statement's columns and row arrays to the most recent `periods`. */
export function sliceReportedStatement(statement: ReportedStatement, periods: PeriodCount): ReportedStatement {
  if (periods === "ALL") return statement;
  const n = Number(periods);
  if (!Number.isFinite(n) || n <= 0 || statement.columns.length <= n) return statement;
  const start = statement.columns.length - n;
  return {
    ...statement,
    columns: statement.columns.slice(start),
    rows: statement.rows.map((row) => ({
      ...row,
      values: row.values.slice(start),
      display: row.display.slice(start),
    })),
  };
}

/** Filters as-reported statement rows by label or XBRL defref tag (case-insensitive). */
export function filterReportedRows(rows: ReportedRow[], query: string): ReportedRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter(
    (r) => r.label.toLowerCase().includes(q) || (r.tag !== null && r.tag.toLowerCase().includes(q)),
  );
}

/** Filters FilingSummary.xml catalog entries for the NOTES picker. */
export function filterCatalogEntries(catalog: FilingTableEntry[], query: string): FilingTableEntry[] {
  const q = query.trim().toLowerCase();
  const pickable = catalog.filter((e) => !e.isParenthetical);
  if (!q) return pickable;
  return pickable.filter(
    (e) =>
      e.shortName.toLowerCase().includes(q) ||
      e.longName.toLowerCase().includes(q) ||
      e.menuCategory.toLowerCase().includes(q) ||
      e.htmlFile.toLowerCase().includes(q),
  );
}

export const LINE_LABELS: Record<FaLine, string> = {
  revenue: "Revenue",
  grossProfit: "Gross profit",
  operatingIncome: "Operating income",
  netIncome: "Net income",
  epsDiluted: "Diluted EPS",
  dilutedShares: "Diluted shares",
  cash: "Cash",
  totalAssets: "Total assets",
  totalLiabilities: "Total liabilities",
  equity: "Shareholders' equity",
  longTermDebt: "Long-term debt",
  operatingCashFlow: "Operating cash flow",
  capex: "Capex",
  dividendsPerShare: "Dividends per share",
};

export type Fmt = "money" | "perShare" | "pct";

/** Money lines in millions with one decimal, per-share lines with two decimals, shares in millions. */
export function lineFmt(line: FaLine): Fmt {
  return line === "epsDiluted" || line === "dividendsPerShare" ? "perShare" : "money";
}

/** A number as text, or "n/a" for null. Money in millions to one decimal, per share to two, percent to one. */
export function fmtValue(v: number | null | undefined, fmt: Fmt): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "n/a";
  let text: string;
  if (fmt === "money") text = Math.abs(v / 1e6).toLocaleString("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  else if (fmt === "perShare") text = Math.abs(v).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  else text = `${Math.abs(v * 100).toFixed(1)}%`;
  const zero = Number(text.replace(/[^0-9.]/g, "")) === 0;
  return v < 0 && !zero ? `${MINUS}${text}` : text;
}

/** A multiple such as 28.4x, or n/a. */
export function fmtMultiple(v: number | null): string {
  return v === null ? "n/a" : `${v.toFixed(1)}x`;
}

export function fmtPct(v: number | null): string {
  return v === null ? "n/a" : fmtValue(v, "pct");
}

const num = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function ratio(a: number | null, b: number | null): number | null {
  return a === null || b === null || b === 0 ? null : a / b;
}

/** Operating cash flow minus capex. */
export function freeCashFlow(v: Vals): number | null {
  const o = num(v.operatingCashFlow);
  const c = num(v.capex);
  return o === null || c === null ? null : o - c;
}

export type SumRowId = FaLine | "fcf" | "grossMargin" | "operatingMargin" | "netMargin";

export interface Row {
  id: SumRowId;
  label: string;
  fmt: Fmt;
  get: (v: Vals) => number | null;
  /** The statement line behind it, for the tag hover and the derived marker. */
  line: FaLine | null;
}

const lineRow = (line: FaLine): Row => ({ id: line, label: LINE_LABELS[line], fmt: lineFmt(line), get: (v) => num(v[line]), line });

const SUM_LINES: FaLine[] = ["revenue", "operatingIncome", "netIncome", "epsDiluted", "cash", "longTermDebt", "operatingCashFlow"];

const marginRow = (id: SumRowId, label: string, top: FaLine): Row => ({
  id,
  label,
  fmt: "pct",
  get: (v) => ratio(num(v[top]), num(v.revenue)),
  line: null,
});

export const SUM_ROWS: Row[] = [
  ...SUM_LINES.map(lineRow),
  { id: "fcf", label: "Free cash flow", fmt: "money", get: freeCashFlow, line: null },
  marginRow("grossMargin", "Gross margin", "grossProfit"),
  marginRow("operatingMargin", "Operating margin", "operatingIncome"),
  marginRow("netMargin", "Net margin", "netIncome"),
];

export function statementRows(view: "IS" | "BS" | "CF"): Row[] {
  return FA_LINES.filter((l) => FA_STATEMENT[l] === view).map(lineRow);
}

/**
 * Trailing twelve months from the last four quarters. Flows are summed when all four have a value,
 * stock items come from the latest quarter. Null when there are fewer than four quarters.
 */
export function ttmOf(quarterly: FaPeriod[]): Vals | null {
  if (quarterly.length < 4) return null;
  const last4 = quarterly.slice(-4);
  const out: Vals = {};
  for (const line of FA_LINES) {
    if (FA_KIND[line] === "stock") {
      out[line] = num(last4[3]?.values[line]);
      continue;
    }
    const xs = last4.map((q) => num(q.values[line]));
    out[line] = xs.every((x): x is number => x !== null) ? xs.reduce((a, b) => a + b, 0) : null;
  }
  return out;
}

/** The balance sheet of the newest period, quarter or year. */
export function latestBalance(r: Pick<FundamentalsResponse, "annual" | "quarterly">): Vals | null {
  const a = r.annual[r.annual.length - 1];
  const q = r.quarterly[r.quarterly.length - 1];
  const p = a && q ? (q.end >= a.end ? q : a) : (q ?? a);
  return p ? p.values : null;
}

export interface Valuation {
  marketCap: number | null;
  pe: number | null;
  pb: number | null;
  evSales: number | null;
  dividendYield: number | null;
  fcfYield: number | null;
}

export const NO_VALUATION: Valuation = { marketCap: null, pe: null, pb: null, evSales: null, dividendYield: null, fcfYield: null };

/** True when a quote in `quoteCcy` can be set against figures reported in `reportCcy`. */
export function currenciesMatch(quoteCcy: string | null | undefined, reportCcy: string | null | undefined): boolean {
  if (!quoteCcy) return false;
  return quoteCcy === reportCcy || (quoteCcy === "USD" && (reportCcy ?? "USD") === "USD");
}

/** Price times shares outstanding, or null. */
export function marketCapOf(price: number | null, shares: number | null): number | null {
  return price === null || shares === null || price <= 0 || shares <= 0 ? null : price * shares;
}

/** Valuation ratios at `price`. Anything that cannot be worked out is null. */
export function valuationOf(r: FundamentalsResponse, price: number | null): Valuation {
  if (price === null || !(price > 0)) return NO_VALUATION;
  const lastFy = r.annual[r.annual.length - 1]?.values ?? {};
  const ttm = ttmOf(r.quarterly);
  const pick = (f: (v: Vals) => number | null): number | null => (ttm ? f(ttm) : null) ?? f(lastFy);
  const cap = marketCapOf(price, r.sharesOutstanding?.value ?? null);
  const bal = latestBalance(r);

  const eps = pick((v) => num(v.epsDiluted));
  const equity = bal ? num(bal.equity) : null;
  const cash = bal ? num(bal.cash) : null;
  const debt = bal ? num(bal.longTermDebt) : null;
  const revenue = pick((v) => num(v.revenue));
  const dps = pick((v) => num(v.dividendsPerShare));
  const fcf = pick(freeCashFlow);

  return {
    marketCap: cap,
    pe: eps !== null && eps > 0 ? price / eps : null,
    pb: cap !== null && equity !== null && equity > 0 ? cap / equity : null,
    evSales: cap !== null && cash !== null && debt !== null && revenue !== null && revenue > 0 ? (cap + debt - cash) / revenue : null,
    dividendYield: dps !== null && dps >= 0 ? dps / price : null,
    fcfYield: cap !== null && fcf !== null ? fcf / cap : null,
  };
}

/** Market cap as "$3.2T" style short text, or n/a. */
export function fmtCap(v: number | null): string {
  if (v === null) return "n/a";
  const a = Math.abs(v);
  if (a >= 1e12) return `${(v / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  return `${(v / 1e6).toFixed(1)}M`;
}

export const RATIO_ROWS = [
  "Gross margin",
  "Operating margin",
  "Net margin",
  "Revenue growth",
  "EPS growth",
  "Return on equity",
  "Debt to equity",
] as const;

export interface RatioColumn {
  label: string;
  values: (number | null)[];
}

/** Growth against `prev`, null when the base is zero or negative. */
export function growth(cur: number | null, prev: number | null): number | null {
  return cur === null || prev === null || prev <= 0 ? null : cur / prev - 1;
}

/**
 * One column per period in RATIO_ROWS order. Growth compares with the same period a year earlier
 * (the previous year, or four quarters back), using the whole series so the first shown column has a base.
 */
export function ratiosFor(series: FaPeriod[], lag: number): RatioColumn[] {
  return series.map((p, i) => {
    const v = p.values;
    const prev = i >= lag ? (series[i - lag]?.values ?? null) : null;
    return {
      label: p.label,
      values: [
        ratio(num(v.grossProfit), num(v.revenue)),
        ratio(num(v.operatingIncome), num(v.revenue)),
        ratio(num(v.netIncome), num(v.revenue)),
        prev ? growth(num(v.revenue), num(prev.revenue)) : null,
        prev ? growth(num(v.epsDiluted), num(prev.epsDiluted)) : null,
        (() => {
          const eq = num(v.equity);
          return eq !== null && eq > 0 ? ratio(num(v.netIncome), eq) : null;
        })(),
        (() => {
          const eq = num(v.equity);
          return eq !== null && eq > 0 ? ratio(num(v.longTermDebt), eq) : null;
        })(),
      ],
    };
  });
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "0126" to "26 Jan", or null for anything else. */
export function fiscalYearEndText(mmdd: string | null | undefined): string | null {
  const m = /^(\d{2})(\d{2})$/.exec(mmdd ?? "");
  const month = m ? MONTHS[Number(m[1]) - 1] : undefined;
  return m && month ? `${Number(m[2])} ${month}` : null;
}

export const INSIDER_FORMS = ["3", "4", "5", "3/A", "4/A", "5/A"];

/** Builds `<SYMBOL>_FA_<VIEW>_<PERIOD>.xlsx` filename with unsafe characters stripped. */
export function faExportFilename(symbol: string, view: FaView | "ALL", period: "A" | "Q"): string {
  const cleanSym = symbol.toUpperCase().replace(/[^A-Z0-9._-]+/g, "_") || "SEC";
  return `${cleanSym}_FA_${view}_${period}.xlsx`;
}

function xlsxNumeric(v: number | null | undefined, fmt: Fmt): XlsxCell {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  if (fmt === "money") return Number((v / 1e6).toFixed(4));
  if (fmt === "perShare") return Number(v.toFixed(4));
  return Number((v * 100).toFixed(2));
}

/** Converts an as-reported statement (or NOTES filing table) into an Excel worksheet. */
export function buildReportedXlsxSheet(name: string, statement: ReportedStatement, subtitle?: string): XlsxSheet {
  const rows: XlsxRow[] = [
    { cells: [statement.title || name], bold: true },
  ];
  const meta = [statement.unitNote, statement.isIfrs ? "IFRS" : "", subtitle ?? ""].filter(Boolean).join(" · ");
  if (meta) rows.push({ cells: [meta] });
  rows.push({
    cells: ["Line item", ...statement.columns.map((c) => c.label)],
    header: true,
  });

  for (const row of statement.rows) {
    const indent = row.level > 0 ? "  ".repeat(Math.min(5, row.level)) : "";
    const cells: XlsxCell[] = [
      `${indent}${row.label}`,
      ...statement.columns.map((_, i): XlsxCell => {
        const val = row.values[i];
        if (typeof val === "number" && Number.isFinite(val)) return val;
        return row.display[i] ?? "";
      }),
    ];
    rows.push({
      cells,
      bold: row.isAbstract,
      total: row.isTotal,
    });
  }

  return { name, rows };
}

/** Converts a standardised FA statement/summary view into an Excel worksheet. */
export function buildStandardXlsxSheet(
  name: string,
  view: "SUM" | "IS" | "BS" | "CF",
  r: FundamentalsResponse,
  shown: FaPeriod[],
  period: "A" | "Q",
): XlsxSheet {
  const cols: { label: string; values: Vals }[] = shown.map((p) => ({ label: p.label, values: p.values }));
  if (view === "SUM" && period === "A") {
    const ttm = ttmOf(r.quarterly);
    if (ttm) cols.push({ label: "TTM", values: ttm });
  }
  const currency = r.currency ?? "USD";
  const rowsDef = view === "SUM" ? SUM_ROWS : statementRows(view);
  const rows: XlsxRow[] = [
    { cells: [`${r.entityName ?? r.listingId} — ${name}`], bold: true },
    { cells: [`${currency} in millions; per share in ${currency}; margins in %${view === "SUM" && period === "A" ? " (TTM = last 4 quarters)" : ""}`] },
    { cells: ["Line item", ...cols.map((c) => c.label)], header: true },
    ...rowsDef.map((row): XlsxRow => ({
      cells: [
        row.fmt === "pct" ? `${row.label} (%)` : row.label,
        ...cols.map((c) => xlsxNumeric(row.get(c.values), row.fmt)),
      ],
    })),
  ];
  return { name, rows };
}

/** Converts the ratios table into an Excel worksheet. */
export function buildRatioXlsxSheet(
  name: string,
  r: FundamentalsResponse,
  series: FaPeriod[],
  shown: FaPeriod[],
  period: "A" | "Q",
): XlsxSheet {
  const lag = period === "Q" ? 4 : 1;
  const cols = ratiosFor(series, lag).slice(-shown.length);
  const rows: XlsxRow[] = [
    { cells: [`${r.entityName ?? r.listingId} — Ratios`], bold: true },
    { cells: ["Values in %"] },
    { cells: ["Ratio", ...shown.map((p) => p.label)], header: true },
    ...RATIO_ROWS.map((label, i): XlsxRow => ({
      cells: [label, ...cols.map((c) => xlsxNumeric(c.values[i] ?? null, "pct"))],
    })),
  ];
  return { name, rows };
}

/** Builds the multi-sheet Export All workbook using loaded reported statements + standardised summary/ratios. */
export function buildFaAllSheets({
  r,
  stmts,
  period,
  periods,
}: {
  r: FundamentalsResponse | null;
  stmts: ReportedStatementsResponse | null;
  period: "A" | "Q";
  periods: PeriodCount;
}): XlsxSheet[] {
  const series = r ? (period === "Q" ? r.quarterly : r.annual) : [];
  const shown = sliceByPeriod(series, periods);
  const sheets: XlsxSheet[] = [];

  if (r && shown.length > 0) {
    sheets.push(buildStandardXlsxSheet("Summary", "SUM", r, shown, period));
  }

  const stmtDefs: { kind: "IS" | "BS" | "CF" | "EQ"; name: string }[] = [
    { kind: "IS", name: "Income Statement" },
    { kind: "BS", name: "Balance Sheet" },
    { kind: "CF", name: "Cash Flow" },
    { kind: "EQ", name: "Equity" },
  ];

  for (const { kind, name } of stmtDefs) {
    const reported = stmts?.statements[kind];
    if (reported) {
      sheets.push(buildReportedXlsxSheet(name, sliceReportedStatement(reported, periods)));
    } else if (kind !== "EQ" && r && shown.length > 0) {
      sheets.push(buildStandardXlsxSheet(name, kind, r, shown, period));
    }
  }

  if (r && shown.length > 0) {
    sheets.push(buildRatioXlsxSheet("Ratios", r, series, shown, period));
  }

  return sheets;
}
