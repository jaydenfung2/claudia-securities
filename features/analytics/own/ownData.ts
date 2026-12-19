import { api, type Filing, type FilingsResponse } from "@shared/api";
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

/** Parses Nasdaq institutional-holdings API response into typed rows. */
export function parseInstitutionalHoldings(
  raw: unknown,
  totalSharesOutstanding: number | null = null,
): InstHolder[] {
  const data = (raw as { data?: Record<string, unknown> } | null)?.data;
  if (!data) return [];

  const ownershipSummary = data["ownershipSummary"] as Record<string, { value?: string }> | undefined;
  const summaryTotalShares =
    totalSharesOutstanding ??
    parseNasdaqNumber(ownershipSummary?.["SharesOutstandingPCT"]?.value ? null : ownershipSummary?.["TotalSharesOutstanding"]?.value);

  const holdingsBlock = (data["holdingsTransactions"] as { table?: { rows?: Record<string, unknown>[] } } | undefined)
    ?.table;
  const rows = Array.isArray(holdingsBlock?.rows) ? holdingsBlock.rows : [];

  const holders: InstHolder[] = [];
  for (const row of rows) {
    const ownerName = extractString(row, "ownerName");
    if (!ownerName) continue;
    const sharesHeld = parseNasdaqNumber(extractString(row, "sharesHeld"));
    const sharesChange = parseNasdaqNumber(extractString(row, "sharesChange"));
    const sharesChangePct = parseNasdaqNumber(extractString(row, "sharesChangePCT"));
    // Nasdaq reports institutional market value in thousands of USD (e.g. "$123,456,789").
    const rawMarketValue = parseNasdaqNumber(extractString(row, "marketValue"));
    const marketValue = rawMarketValue !== null ? rawMarketValue * 1000 : null;
    const explicitPct = parseNasdaqNumber(extractString(row, "pctOfShares") ?? extractString(row, "sharesHeldPct"));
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
      interest: parseNasdaqNumber(extractString(row, "interest")),
      avgDailyShareVolume: parseNasdaqNumber(extractString(row, "avgDailyShareVolume")),
      daysToCover: parseNasdaqNumber(extractString(row, "daysToCover")),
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

/** Fetches top institutional holders from Nasdaq public API, degrading gracefully on errors or non-US symbols. */
export async function fetchInstitutionalHoldings(
  symbol: string,
  limit = 25,
  totalSharesOutstanding: number | null = null,
): Promise<{ holders: InstHolder[]; sourceError: string | null }> {
  if (!isLikelyUsSymbol(symbol)) return { holders: [], sourceError: null };
  const clean = cleanUsSymbol(symbol);
  if (!clean) return { holders: [], sourceError: null };
  const clamped = Math.max(1, Math.min(100, Math.round(limit)));
  try {
    const path = `/api/company/${encodeURIComponent(clean)}/institutional-holdings?limit=${clamped}&type=TOTAL&sortColumn=marketValue&sortOrder=DESC`;
    const res = await getPlatform().external("nasdaq-api", path);
    if (res.status < 200 || res.status >= 300) {
      return { holders: [], sourceError: `Nasdaq returned HTTP ${res.status}.` };
    }
    const json = JSON.parse(res.body) as unknown;
    return { holders: parseInstitutionalHoldings(json, totalSharesOutstanding), sourceError: null };
  } catch {
    return { holders: [], sourceError: "Could not load institutional holdings." };
  }
}

/** Fetches short-interest history from Nasdaq public API, degrading gracefully on errors or non-US symbols. */
export async function fetchShortInterest(
  symbol: string,
): Promise<{ rows: ShortInterestRow[]; sourceError: string | null }> {
  if (!isLikelyUsSymbol(symbol)) return { rows: [], sourceError: null };
  const clean = cleanUsSymbol(symbol);
  if (!clean) return { rows: [], sourceError: null };
  try {
    const path = `/api/quote/${encodeURIComponent(clean)}/short-interest?assetclass=stocks`;
    const res = await getPlatform().external("nasdaq-api", path);
    if (res.status < 200 || res.status >= 300) {
      return { rows: [], sourceError: `Nasdaq returned HTTP ${res.status}.` };
    }
    const json = JSON.parse(res.body) as unknown;
    return { rows: parseShortInterest(json), sourceError: null };
  } catch {
    return { rows: [], sourceError: "Could not load short interest." };
  }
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
