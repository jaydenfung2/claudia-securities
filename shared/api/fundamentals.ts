/**
 * Fundamentals API contract (US filers, from SEC EDGAR XBRL). Free, no provider credits.
 * The Worker calls data.sec.gov with a User-Agent naming the signed-in user's email, as SEC's
 * fair-access rules ask, reduces the answers to one compact summary per company and keeps it
 * in R2. It rebuilds only when a newer 10-K/10-Q (or 20-F/40-F) has been filed.
 */

/** Line items, in display order. Each comes from a short fallback list of us-gaap (or ifrs-full) tags. */
export const FA_LINES = [
  "revenue",
  "grossProfit",
  "operatingIncome",
  "netIncome",
  "epsDiluted",
  "dilutedShares",
  "cash",
  "totalAssets",
  "totalLiabilities",
  "equity",
  "longTermDebt",
  "operatingCashFlow",
  "capex",
  "dividendsPerShare",
] as const;
export type FaLine = (typeof FA_LINES)[number];

/** Which statement a line belongs to, for the IS/BS/CF views. */
export const FA_STATEMENT: Readonly<Record<FaLine, "IS" | "BS" | "CF">> = {
  revenue: "IS",
  grossProfit: "IS",
  operatingIncome: "IS",
  netIncome: "IS",
  epsDiluted: "IS",
  dilutedShares: "IS",
  dividendsPerShare: "IS",
  cash: "BS",
  totalAssets: "BS",
  totalLiabilities: "BS",
  equity: "BS",
  longTermDebt: "BS",
  operatingCashFlow: "CF",
  capex: "CF",
};

/** "flow" lines cover a period (Q4 is derived as FY minus 9M YTD). "stock" lines are a balance at period end. */
export const FA_KIND: Readonly<Record<FaLine, "flow" | "stock">> = {
  revenue: "flow",
  grossProfit: "flow",
  operatingIncome: "flow",
  netIncome: "flow",
  epsDiluted: "flow",
  dilutedShares: "flow",
  dividendsPerShare: "flow",
  operatingCashFlow: "flow",
  capex: "flow",
  cash: "stock",
  totalAssets: "stock",
  totalLiabilities: "stock",
  equity: "stock",
  longTermDebt: "stock",
};

/** One period column. */
export interface FaPeriod {
  /** e.g. "FY2025" or "Q3 FY2025" (the company's fiscal labels from the filing). */
  label: string;
  fiscalYear: number;
  /** 1-4 for quarters, null for a full year. */
  fiscalQuarter: number | null;
  /** YYYY-MM-DD */
  start: string | null;
  end: string;
  /** Form and filing date of the filing the values came from (latest filed wins on restatement). */
  form: string;
  filed: string;
  /** Values in the reporting currency (or per share / shares), null when not reported. Q4 flows derived as FY minus 9M. */
  values: Partial<Record<FaLine, number | null>>;
  /** Lines whose value was derived (e.g. Q4 = FY - 9M), shown with a marker. */
  derived?: FaLine[];
}

/** GET /api/fundamentals/:listingId */
export interface FundamentalsResponse {
  listingId: string;
  /** SEC company number, 10 digits with leading zeros, or null when no filer was found. */
  cik: string | null;
  entityName: string | null;
  /** e.g. "USD". */
  currency: string | null;
  /** "us-gaap" or "ifrs-full", the taxonomy most lines came from. */
  taxonomy: string | null;
  /** The tag used for each line (shown on hover). */
  tags: Partial<Record<FaLine, string>>;
  /** Newest last. Up to 10 fiscal years. */
  annual: FaPeriod[];
  /** Newest last. Up to 12 quarters. */
  quarterly: FaPeriod[];
  /** dei:EntityCommonStockSharesOutstanding, latest. */
  sharesOutstanding: { value: number; asOf: string } | null;
  /** Latest filing used to build this summary. */
  latestFiling: { form: string; filed: string; accession: string } | null;
  /** ISO UTC when the summary was built. */
  builtAt: string | null;
  stale: boolean;
  /** Why data is missing or stale: no_filer (ticker not in SEC's list), not_us, sec_error. null when fine. */
  reason: "no_filer" | "not_us" | "sec_error" | null;
}

/** One row of GET /api/fundamentals/:listingId/filings (newest first, up to 200). */
export interface Filing {
  form: string;
  /** YYYY-MM-DD */
  filed: string;
  /** Period of report, YYYY-MM-DD, or null. */
  reportDate: string | null;
  accession: string;
  /** Short description from EDGAR (primaryDocDescription), may be empty. */
  description: string;
  /** Link to the primary document on www.sec.gov. */
  url: string;
}

/** GET /api/fundamentals/:listingId/filings */
export interface FilingsResponse {
  listingId: string;
  cik: string | null;
  entityName: string | null;
  /** SIC industry description, e.g. "Semiconductors & Related Devices". */
  industry: string | null;
  sic: string | null;
  /** MMDD, e.g. "0126". */
  fiscalYearEnd: string | null;
  filings: Filing[];
  stale: boolean;
  reason: "no_filer" | "not_us" | "sec_error" | null;
}

/** Classification of an EDGAR FilingSummary.xml <Report> entry. */
export type StatementKind = "IS" | "BS" | "CF" | "EQ" | "CI" | "OTHER";

/** One <Report> entry parsed from FilingSummary.xml. */
export interface FilingTableEntry {
  shortName: string;
  longName: string;
  htmlFile: string;
  menuCategory: string;
  role: string;
  statementKind: StatementKind;
  isParenthetical: boolean;
}

/** One period column in a parsed as-reported statement or filing table. */
export interface ReportedPeriodColumn {
  /** Compact display label, e.g. "Jan 26, 2025" or "3M Oct 27, 2024". */
  label: string;
  /** Period end date ISO YYYY-MM-DD when parsed, or null. */
  endDate: string | null;
  /** Period duration marker, e.g. "12M", "3M", "6M", "9M", "As of", or "". */
  span: string;
  /** Source filing metadata when stitched. */
  form?: string;
  accession?: string;
  filed?: string;
}

/** One row in a parsed as-reported statement or filing table. */
export interface ReportedRow {
  /** Stable unique row key within the statement (defref tag or tag#n or normalised label). */
  key: string;
  label: string;
  /** Exact XBRL tag from defref_* (e.g. "us-gaap_Revenues" or "nvda_ComputeAndNetworkingRevenue"). Null if untagged. */
  tag: string | null;
  /** True when the row uses a company-specific extension tag (class="pl custom" or non-standard prefix). */
  isCustom: boolean;
  /** True for bold section headers / abstract rows. */
  isAbstract: boolean;
  /** True for underlined subtotal/total rows (class="reu" / "rou"). */
  isTotal: boolean;
  /** Indentation depth (0+). */
  level: number;
  /** Parsed numeric values aligned with statement.columns (null for empty/text/abstract). */
  values: (number | null)[];
  /** Display strings aligned with statement.columns. */
  display: string[];
}

/** Parsed as-reported financial statement or filing footnote table. */
export interface ReportedStatement {
  kind: StatementKind;
  title: string;
  /** Native scale/currency note from report header, e.g. "$ in Millions", "NT$ in Millions". */
  unitNote: string;
  columns: ReportedPeriodColumn[];
  rows: ReportedRow[];
  htmlFile?: string;
  shortName?: string;
  isIfrs?: boolean;
}

/** GET /api/fundamentals/:listingId/statements?period=A|Q&years=5|10 */
export interface ReportedStatementsResponse {
  listingId: string;
  cik: string | null;
  entityName: string | null;
  mode: "A" | "Q";
  statements: Partial<Record<Exclude<StatementKind, "OTHER">, ReportedStatement>>;
  /** Report catalog from the latest filing's FilingSummary.xml (for NOTES picker). */
  catalog: FilingTableEntry[];
  /** Filings stitched into these statements, newest first. */
  filings: { form: string; filed: string; reportDate: string | null; accession: string }[];
  stale: boolean;
  reason: "no_filer" | "not_us" | "sec_error" | null;
}

/** GET /api/fundamentals/:listingId/filing-table?accession=...&report=R*.htm */
export interface FilingTableResponse {
  listingId: string;
  cik: string | null;
  accession: string;
  report: string;
  entry: FilingTableEntry | null;
  statement: ReportedStatement | null;
  stale: boolean;
  reason: "no_filer" | "not_us" | "sec_error" | "not_found" | null;
}
