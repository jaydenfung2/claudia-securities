import { emptyFilings, emptyFunds, loadFilings, loadFundamentals, readStored, US_MICS, type BlobStore } from "../../core/market/filings";
import { SecEdgar } from "../../core/market/providers/sec";
import {
  parseFilingSummary,
  parseReportHtml,
  selectPrimaryStatements,
  stitchStatements,
  type StitchedFilingInput,
} from "../../core/market/statements";
import type {
  Filing,
  FilingTableEntry,
  FilingTableResponse,
  ReportedStatement,
  ReportedStatementsResponse,
  StatementKind,
} from "../api/fundamentals";
import { ApiError } from "../api/client";
import { getLocalData } from "../local/registry";
import type { LocalListing, LocalRoute } from "../local/types";
import { now as clockNow } from "./deps";
import { parseListingId } from "./market";
import { platformFetch } from "./platformFetch";

// The native layer sets the SEC User-Agent (contact email), so none is built here.
const makeSec = (): SecEdgar => new SecEdgar({ fetch: platformFetch, userAgent: "native" });

const ANNUAL_REPORT_FORMS: ReadonlySet<string> = new Set(["10-K", "20-F", "40-F"]);
const QUARTERLY_REPORT_FORMS: ReadonlySet<string> = new Set(["10-Q"]);
const REPORT_FILE_RE = /^R\d+\.htm$/i;

interface Target {
  listingId: string;
  cik: string | null;
  reason: "no_filer" | "not_us" | null;
}

async function resolveTarget(rawId: string): Promise<Target> {
  const parsed = parseListingId(rawId);
  const listing: LocalListing | null = parsed ? await getLocalData().resolveListing(`${parsed.exchange}:${parsed.symbol}`) : null;
  if (!listing) throw new ApiError(404, "not_found", "No such listing.");
  if (!US_MICS.has(listing.exchange)) return { listingId: listing.listingId, cik: null, reason: "not_us" };
  const cik = listing.cik && /^\d{10}$/.test(listing.cik) ? listing.cik : null;
  return { listingId: listing.listingId, cik, reason: cik ? null : "no_filer" };
}

interface StoredFilingStatements extends StitchedFilingInput {
  catalog: FilingTableEntry[];
}

const emptyStatements = (
  listingId: string,
  cik: string | null,
  mode: "A" | "Q",
  reason: "no_filer" | "not_us" | "sec_error" | null,
  stale = false,
): ReportedStatementsResponse => ({
  listingId,
  cik,
  entityName: null,
  mode,
  statements: {},
  catalog: [],
  filings: [],
  stale,
  reason,
});

const emptyTable = (
  listingId: string,
  cik: string | null,
  accession: string,
  report: string,
  reason: "no_filer" | "not_us" | "sec_error" | "not_found" | null,
): FilingTableResponse => ({
  listingId,
  cik,
  accession,
  report,
  entry: null,
  statement: null,
  stale: false,
  reason,
});

const readFilingStmts = (text: string | null) =>
  readStored<StoredFilingStatements>(
    text,
    (v) => typeof v["accession"] === "string" && typeof v["statements"] === "object" && v["statements"] !== null && Array.isArray(v["catalog"]),
  );

const readCachedTable = (text: string | null) =>
  readStored<{ entry: FilingTableEntry | null; statement: ReportedStatement }>(
    text,
    (v) => typeof v["statement"] === "object" && v["statement"] !== null,
  );

async function loadParsedFilingStatements(
  sec: SecEdgar,
  blobs: BlobStore,
  cik: string,
  filing: Filing,
): Promise<StoredFilingStatements | null> {
  const accn = filing.accession.replaceAll("-", "");
  const cacheKey = `sec/filing-stmts/${cik}/${accn}.json`;
  const cached = readFilingStmts(await blobs.get(cacheKey));
  if (cached) return cached;

  const summaryXml = await sec.filingSummary(cik, filing.accession);
  if (!summaryXml) return null;
  const catalog = parseFilingSummary(summaryXml);
  const primaries = selectPrimaryStatements(catalog);
  const entries = Object.entries(primaries) as [Exclude<StatementKind, "OTHER">, FilingTableEntry][];

  const statements: Partial<Record<Exclude<StatementKind, "OTHER">, ReportedStatement>> = {};
  await Promise.all(
    entries.map(async ([kind, entry]) => {
      const html = await sec.filingReport(cik, filing.accession, entry.htmlFile);
      if (!html) return;
      const parsed = parseReportHtml(html);
      statements[kind] = {
        ...parsed,
        kind,
        htmlFile: entry.htmlFile,
        shortName: entry.shortName,
      };
    }),
  );

  const stored: StoredFilingStatements = {
    form: filing.form,
    filed: filing.filed,
    reportDate: filing.reportDate,
    accession: filing.accession,
    catalog,
    statements,
  };
  await blobs.put(cacheKey, JSON.stringify(stored));
  return stored;
}

export interface StatementPeriodSpec {
  count: number;
  all: boolean;
}

const ANNUAL_COUNTS: ReadonlySet<number> = new Set([3, 5, 10]);
const QUARTERLY_COUNTS: ReadonlySet<number> = new Set([4, 8, 12, 16]);

/** Parses `periods` (or legacy `years`) query parameter for statements fetch sizing. */
export function parseStatementPeriods(
  mode: "A" | "Q",
  rawPeriods: string | null,
  rawYears: string | null,
): StatementPeriodSpec {
  const allowed = mode === "Q" ? QUARTERLY_COUNTS : ANNUAL_COUNTS;
  const p = (rawPeriods ?? "").trim().toUpperCase();
  if (p === "ALL") return { count: mode === "Q" ? 16 : 15, all: true };
  if (p) {
    const n = Number(p);
    if (Number.isInteger(n) && allowed.has(n)) return { count: n, all: false };
  }
  const y = (rawYears ?? "").trim().toUpperCase();
  if (y === "ALL") return { count: mode === "Q" ? 16 : 15, all: true };
  if (mode === "Q") return { count: y === "10" ? 8 : 4, all: false };
  if (y === "3") return { count: 3, all: false };
  return { count: y === "10" ? 10 : 5, all: false };
}

async function handleStatements(
  listingId: string,
  cik: string,
  mode: "A" | "Q",
  spec: StatementPeriodSpec,
): Promise<ReportedStatementsResponse> {
  const sec = makeSec();
  const blobs = getLocalData().blobs;
  const filingsRes = await loadFilings(sec, listingId, cik, clockNow(), blobs);
  if (!filingsRes.ok && filingsRes.body.filings.length === 0) {
    return emptyStatements(listingId, cik, mode, "sec_error");
  }

  const wantedForms = mode === "Q" ? QUARTERLY_REPORT_FORMS : ANNUAL_REPORT_FORMS;
  const limit = mode === "Q" ? (spec.all ? 16 : Math.min(16, spec.count)) : spec.all ? 6 : Math.min(6, Math.ceil(spec.count / 2) + 1);
  const selected = filingsRes.body.filings.filter((f) => wantedForms.has(f.form)).slice(0, limit);

  if (selected.length === 0) {
    return {
      ...emptyStatements(listingId, cik, mode, filingsRes.ok ? null : "sec_error", filingsRes.body.stale),
      entityName: filingsRes.body.entityName,
    };
  }

  let hadError = !filingsRes.ok;
  const results = await Promise.all(
    selected.map(async (f) => {
      try {
        return await loadParsedFilingStatements(sec, blobs, cik, f);
      } catch {
        hadError = true;
        return null;
      }
    }),
  );

  const parsed = results.filter((x): x is StoredFilingStatements => x !== null);
  if (parsed.length === 0) {
    return {
      ...emptyStatements(listingId, cik, mode, "sec_error"),
      entityName: filingsRes.body.entityName,
    };
  }

  const statements = stitchStatements(parsed, mode);
  const newest = parsed[0]!;

  return {
    listingId,
    cik,
    entityName: filingsRes.body.entityName,
    mode,
    statements,
    catalog: newest.catalog,
    filings: parsed.map((p) => ({
      form: p.form,
      filed: p.filed,
      reportDate: p.reportDate,
      accession: p.accession,
    })),
    stale: hadError || filingsRes.body.stale,
    reason: hadError && parsed.length < selected.length ? "sec_error" : null,
  };
}

async function handleFilingTable(
  listingId: string,
  cik: string,
  accession: string,
  report: string,
): Promise<FilingTableResponse> {
  const accn = accession.replaceAll("-", "");
  if (!accn || !/^\d+$/.test(accn)) {
    throw new ApiError(400, "bad_request", "Invalid accession number.");
  }
  if (!REPORT_FILE_RE.test(report)) {
    throw new ApiError(400, "bad_request", "Invalid report filename.");
  }

  const blobs = getLocalData().blobs;
  const cacheKey = `sec/filing-table/${cik}/${accn}/${report}.json`;
  const cached = readCachedTable(await blobs.get(cacheKey));
  if (cached) {
    return {
      listingId,
      cik,
      accession,
      report,
      entry: cached.entry,
      statement: cached.statement,
      stale: false,
      reason: null,
    };
  }

  // Enrich with catalog metadata when the filing summary was already cached.
  const stmtsCached = readFilingStmts(await blobs.get(`sec/filing-stmts/${cik}/${accn}.json`));
  const entry = stmtsCached?.catalog.find((e) => e.htmlFile.toLowerCase() === report.toLowerCase()) ?? null;

  try {
    const html = await makeSec().filingReport(cik, accession, report);
    if (!html) return emptyTable(listingId, cik, accession, report, "not_found");
    const parsed = parseReportHtml(html);
    const statement: ReportedStatement = {
      ...parsed,
      ...(entry ? { kind: entry.statementKind, shortName: entry.shortName } : {}),
      htmlFile: report,
    };
    await blobs.put(cacheKey, JSON.stringify({ entry, statement }));
    return {
      listingId,
      cik,
      accession,
      report,
      entry,
      statement,
      stale: false,
      reason: null,
    };
  } catch {
    return emptyTable(listingId, cik, accession, report, "sec_error");
  }
}

export const fundamentalsRoutes: LocalRoute[] = [
  {
    pattern: "/api/fundamentals/:listingId/statements",
    handler: async (req) => {
      const t = await resolveTarget(req.params["listingId"] ?? "");
      const mode = (req.query.get("period") ?? "").toUpperCase() === "Q" ? "Q" : "A";
      const spec = parseStatementPeriods(mode, req.query.get("periods"), req.query.get("years"));
      if (t.reason || !t.cik) return emptyStatements(t.listingId, t.cik, mode, t.reason);
      return handleStatements(t.listingId, t.cik, mode, spec);
    },
  },
  {
    pattern: "/api/fundamentals/:listingId/filing-table",
    handler: async (req) => {
      const t = await resolveTarget(req.params["listingId"] ?? "");
      const accession = (req.query.get("accession") ?? "").trim();
      const report = (req.query.get("report") ?? "").trim();
      if (t.reason || !t.cik) return emptyTable(t.listingId, t.cik, accession, report, t.reason);
      return handleFilingTable(t.listingId, t.cik, accession, report);
    },
  },
  {
    pattern: "/api/fundamentals/:listingId/filings",
    handler: async (req) => {
      const t = await resolveTarget(req.params["listingId"] ?? "");
      if (t.reason || !t.cik) return emptyFilings(t.listingId, t.cik, t.reason);
      return (await loadFilings(makeSec(), t.listingId, t.cik, clockNow(), getLocalData().blobs)).body;
    },
  },
  {
    pattern: "/api/fundamentals/:listingId",
    handler: async (req) => {
      const t = await resolveTarget(req.params["listingId"] ?? "");
      if (t.reason || !t.cik) return emptyFunds(t.listingId, t.cik, t.reason);
      return loadFundamentals(makeSec(), getLocalData().blobs, clockNow(), t.listingId, t.cik);
    },
  },
];
