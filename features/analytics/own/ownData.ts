import { api, type Filing, type FilingsResponse } from "@shared/api";
import { fetchYahooQuoteSummary, type YahooQuoteSummaryResult } from "@shared/market";
import { getPlatform } from "@shared/platform";
import { parseNasdaqNumber } from "./ownMath";
import type { ActivistFilingTag, InstHolder, ShortInterestRow } from "./types";

const ACTIVIST_RE = /\b(SC\s*13[DG]|13[DG])(\/A)?\b/i;

const NON_US_EXCHANGE_SUFFIXES = new Set(["L", "T", "F", "S", "V", "HK", "TO", "PA", "DE", "AX", "SS", "SZ", "AS", "MI", "MC", "SW", "ST", "OL", "CO", "HE", "KS", "KQ", "TW", "NS", "BO", "SA", "MX", "SI"]);

/** Returns false for obvious non-US symbols (e.g. "AZN.L", "XLON:AZN", "0700.HK"). */
export function isLikelyUsSymbol(symbol: string): boolean {
  const clean = symbol.trim().toUpperCase();
  if (!clean) return false;
  if (clean.includes(":")) {
    const [mic] = clean.split(":");
    return mic === "XNAS" || mic === "XNYS" || mic === "ARCX" || mic === "BATS" || mic === "XASE" || mic === "IEXG";
  }
  const dotParts = clean.split(".");
  if (dotParts.length > 1) {
    const suffix = dotParts.at(-1) ?? "";
    if (NON_US_EXCHANGE_SUFFIXES.has(suffix)) return false;
    // US share classes are single-letter suffixes like BRK.B or BF.A.
    return suffix.length === 1 && /[A-Z]/.test(suffix);
  }
  return /^[A-Z0-9-]+$/.test(clean);
}

function cleanUsSymbol(symbol: string): string {
  const trimmed = symbol.trim().toUpperCase();
  const base = trimmed.includes(":") ? trimmed.split(":").at(-1) ?? "" : trimmed;
  return base.replace(/[^A-Z0-9._-]/g, "");
}

function extractString(obj: Record<string, unknown>, key: string): string | null {
  const v = obj[key];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function extractNum(obj: Record<string, unknown>, key: string): number | null {
  const v = obj[key];
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") return parseNasdaqNumber(v);
  return null;
}

/** Parses Nasdaq institutional-holdings API response into typed rows. */
export function parseInstitutionalHoldings(
  raw: unknown,
  totalSharesOutstanding: number | null = null,
): InstHolder[] {
  const data = (raw as { data?: Record<string, unknown> } | null)?.data;
  if (!data) return [];

  const ownershipSummary = data["ownershipSummary"] as Record<string, { value?: string }> | undefined;
  // Nasdaq reports ShareoutstandingTotal in millions of shares (e.g. "24,000").
  const rawTotalMillions = parseNasdaqNumber(
    ownershipSummary?.["ShareoutstandingTotal"]?.value ?? ownershipSummary?.["TotalSharesOutstanding"]?.value,
  );
  const summaryTotalShares =
    totalSharesOutstanding ??
    (rawTotalMillions !== null && rawTotalMillions > 0 ? rawTotalMillions * 1_000_000 : null);

  const holdingsBlock = (data["holdingsTransactions"] as { table?: { rows?: Record<string, unknown>[] } } | undefined)
    ?.table;
  const rows = Array.isArray(holdingsBlock?.rows) ? holdingsBlock.rows : [];

  const holders: InstHolder[] = [];
  for (const row of rows) {
    const ownerName = extractString(row, "ownerName");
    if (!ownerName) continue;
    const sharesHeld = extractNum(row, "sharesHeld");
    const sharesChange = extractNum(row, "sharesChange");
    const sharesChangePct = extractNum(row, "sharesChangePCT");
    // Nasdaq reports institutional market value in thousands of USD (e.g. "$123,456,789").
    const rawMarketValue = extractNum(row, "marketValue");
    const marketValue = rawMarketValue !== null ? rawMarketValue * 1000 : null;
    const explicitPct = extractNum(row, "pctOfShares") ?? extractNum(row, "sharesHeldPct");
    const pctOfShares =
      explicitPct !== null
        ? explicitPct
        : sharesHeld !== null && summaryTotalShares !== null && summaryTotalShares > 0
          ? (sharesHeld / summaryTotalShares) * 100
          : null;
    const cik = extractString(row, "cik");
    const relUrl = extractString(row, "url");
    const url = relUrl ? (relUrl.startsWith("http") ? relUrl : `https://www.nasdaq.com${relUrl.startsWith("/") ? "" : "/"}${relUrl}`) : null;

    holders.push({
      ownerName,
      date: extractString(row, "date"),
      sharesHeld,
      sharesChange,
      sharesChangePct,
      marketValue,
      pctOfShares,
      cik,
      url,
    });
  }
  return holders;
}

/** Parses Nasdaq short-interest API response into newest-first typed rows. */
export function parseShortInterest(raw: unknown): ShortInterestRow[] {
  const data = (raw as { data?: Record<string, unknown> } | null)?.data;
  const table = data?.["shortInterestTable"] as { rows?: Record<string, unknown>[] } | undefined;
  const rows = Array.isArray(table?.rows) ? table.rows : [];
  const parsed: ShortInterestRow[] = [];
  for (const row of rows) {
    const settlementDate = extractString(row, "settlementDate");
    if (!settlementDate) continue;
    parsed.push({
      settlementDate,
      interest: extractNum(row, "interest"),
      avgDailyShareVolume: extractNum(row, "avgDailyShareVolume"),
      daysToCover: extractNum(row, "daysToCover"),
    });
  }
  return parsed;
}

/** Filters SEC EDGAR filings for activist/beneficial ownership disclosures (Schedule 13D/13G). */
export function parseActivistFilings(filings: readonly Filing[]): ActivistFilingTag[] {
  const tags: ActivistFilingTag[] = [];
  for (const f of filings) {
    if (ACTIVIST_RE.test(f.form)) {
      tags.push({
        form: f.form,
        filed: f.filed,
        description: f.description,
        url: f.url,
        accession: f.accession,
      });
    }
  }
  return tags;
}

/** Parses Yahoo quoteSummary institutionOwnership into InstHolder[] (values already in full USD). */
export function parseYahooInstitutionalHoldings(
  summary: YahooQuoteSummaryResult | null | undefined,
  totalSharesOutstanding: number | null = null,
): InstHolder[] {
  const list = summary?.institutionOwnership?.ownershipList;
  if (!Array.isArray(list)) return [];
  const summaryTotalShares =
    totalSharesOutstanding ??
    (typeof summary?.defaultKeyStatistics?.sharesOutstanding?.raw === "number" &&
    summary.defaultKeyStatistics.sharesOutstanding.raw > 0
      ? summary.defaultKeyStatistics.sharesOutstanding.raw
      : null);

  const out: InstHolder[] = [];
  for (const item of list) {
    const ownerName = item.organization?.trim() ?? "";
    if (!ownerName) continue;
    const sharesHeld = typeof item.position?.raw === "number" && Number.isFinite(item.position.raw) ? item.position.raw : null;
    const marketValue = typeof item.value?.raw === "number" && Number.isFinite(item.value.raw) ? item.value.raw : null;
    const pctHeldDec = typeof item.pctHeld?.raw === "number" && Number.isFinite(item.pctHeld.raw) ? item.pctHeld.raw : null;
    const pctChgDec = typeof item.pctChange?.raw === "number" && Number.isFinite(item.pctChange.raw) ? item.pctChange.raw : null;
    const pctOfShares =
      pctHeldDec !== null
        ? pctHeldDec * 100
        : sharesHeld !== null && summaryTotalShares !== null && summaryTotalShares > 0
          ? (sharesHeld / summaryTotalShares) * 100
          : null;
    const sharesChangePct = pctChgDec !== null ? pctChgDec * 100 : null;
    const sharesChange =
      sharesHeld !== null && pctChgDec !== null && pctChgDec > -1
        ? Math.round(sharesHeld - sharesHeld / (1 + pctChgDec))
        : null;
    out.push({
      ownerName,
      date: item.reportDate?.fmt ?? null,
      sharesHeld,
      sharesChange,
      sharesChangePct,
      marketValue,
      pctOfShares,
      cik: null,
      url: null,
    });
  }
  return out;
}

/** Parses Yahoo quoteSummary defaultKeyStatistics short interest fields into newest-first ShortInterestRow[]. */
export function parseYahooShortInterest(summary: YahooQuoteSummaryResult | null | undefined): ShortInterestRow[] {
  const stats = summary?.defaultKeyStatistics;
  if (!stats) return [];
  const rows: ShortInterestRow[] = [];
  const interest = typeof stats.sharesShort?.raw === "number" && Number.isFinite(stats.sharesShort.raw) ? stats.sharesShort.raw : null;
  const daysToCover = typeof stats.shortRatio?.raw === "number" && Number.isFinite(stats.shortRatio.raw) ? stats.shortRatio.raw : null;
  const avgDailyShareVolume =
    interest !== null && daysToCover !== null && daysToCover > 0 ? Math.round(interest / daysToCover) : null;
  if (interest !== null || daysToCover !== null) {
    rows.push({
      settlementDate: stats.dateShortInterest?.fmt ?? "Latest",
      interest,
      avgDailyShareVolume,
      daysToCover,
    });
  }
  const prior =
    typeof stats.sharesShortPriorMonth?.raw === "number" && Number.isFinite(stats.sharesShortPriorMonth.raw)
      ? stats.sharesShortPriorMonth.raw
      : null;
  if (prior !== null) {
    rows.push({
      settlementDate: stats.sharesShortPreviousMonthDate?.fmt ?? "Prior month",
      interest: prior,
      avgDailyShareVolume,
      daysToCover: avgDailyShareVolume && avgDailyShareVolume > 0 ? prior / avgDailyShareVolume : null,
    });
  }
  return rows;
}

/** Fetches top institutional holders (Yahoo direct on desktop; Nasdaq with Yahoo fallback on web dev). */
export async function fetchInstitutionalHoldings(
  symbol: string,
  limit = 25,
  totalSharesOutstanding: number | null = null,
): Promise<{ holders: InstHolder[]; sourceError: string | null }> {
  if (!isLikelyUsSymbol(symbol)) return { holders: [], sourceError: null };
  const clean = cleanUsSymbol(symbol);
  if (!clean) return { holders: [], sourceError: null };
  const clamped = Math.max(1, Math.min(100, Math.round(limit)));
  const platform = getPlatform();

  if (platform.kind !== "app") {
    try {
      const path = `/api/company/${encodeURIComponent(clean)}/institutional-holdings?limit=${clamped}&type=TOTAL&sortColumn=marketValue&sortOrder=DESC`;
      const res = await platform.external("nasdaq-api", path);
      if (res.status >= 200 && res.status < 300) {
        const json = JSON.parse(res.body) as unknown;
        const holders = parseInstitutionalHoldings(json, totalSharesOutstanding);
        if (holders.length > 0) return { holders, sourceError: null };
      }
    } catch {
      // Fall through to Yahoo Finance.
    }
  }

  const yahoo = await fetchYahooQuoteSummary(clean);
  const holders = parseYahooInstitutionalHoldings(yahoo, totalSharesOutstanding);
  if (holders.length > 0) return { holders, sourceError: null };
  return { holders: [], sourceError: "Could not load institutional holdings." };
}

/** Fetches short-interest history (Yahoo direct on desktop; Nasdaq with Yahoo fallback on web dev). */
export async function fetchShortInterest(
  symbol: string,
): Promise<{ rows: ShortInterestRow[]; sourceError: string | null }> {
  if (!isLikelyUsSymbol(symbol)) return { rows: [], sourceError: null };
  const clean = cleanUsSymbol(symbol);
  if (!clean) return { rows: [], sourceError: null };
  const platform = getPlatform();

  if (platform.kind !== "app") {
    try {
      const path = `/api/quote/${encodeURIComponent(clean)}/short-interest?assetclass=stocks`;
      const res = await platform.external("nasdaq-api", path);
      if (res.status >= 200 && res.status < 300) {
        const json = JSON.parse(res.body) as unknown;
        const rows = parseShortInterest(json);
        if (rows.length > 0) return { rows, sourceError: null };
      }
    } catch {
      // Fall through to Yahoo Finance.
    }
  }

  const yahoo = await fetchYahooQuoteSummary(clean);
  const rows = parseYahooShortInterest(yahoo);
  if (rows.length > 0) return { rows, sourceError: null };
  return { rows: [], sourceError: "Could not load short interest." };
}

/** Loads SEC EDGAR filings for a listing and extracts 13D/13G activist ownership disclosures. */
export async function fetchActivistFilings(listingId: string): Promise<ActivistFilingTag[]> {
  if (!listingId) return [];
  try {
    const res = await api.get<FilingsResponse>(`/api/fundamentals/${encodeURIComponent(listingId)}/filings`);
    return parseActivistFilings(res.filings ?? []);
  } catch {
    return [];
  }
}
