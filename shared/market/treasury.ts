import { getPlatform } from "@shared/platform";

export const US_TREASURY_TENORS = [
  { col: "1 Mo", label: "1M", years: 1 / 12 },
  { col: "3 Mo", label: "3M", years: 0.25 },
  { col: "6 Mo", label: "6M", years: 0.5 },
  { col: "1 Yr", label: "1Y", years: 1 },
  { col: "2 Yr", label: "2Y", years: 2 },
  { col: "3 Yr", label: "3Y", years: 3 },
  { col: "5 Yr", label: "5Y", years: 5 },
  { col: "7 Yr", label: "7Y", years: 7 },
  { col: "10 Yr", label: "10Y", years: 10 },
  { col: "20 Yr", label: "20Y", years: 20 },
  { col: "30 Yr", label: "30Y", years: 30 },
] as const;

export type UsTreasuryTenorLabel = (typeof US_TREASURY_TENORS)[number]["label"];

export interface UsTreasuryRow {
  /** ISO date YYYY-MM-DD. */
  date: string;
  rates: Partial<Record<UsTreasuryTenorLabel, number>>;
}

function parseUsDate(raw: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw.trim());
  if (!m) return null;
  return `${m[3]}-${m[1]}-${m[2]}`;
}

function splitCsvRow(line: string): string[] {
  return line.split(",").map((c) => c.replace(/^"|"$/g, "").trim());
}

/**
 * Parses a US Treasury daily yield curve CSV into newest-first `UsTreasuryRow` entries.
 * Optionally restrict parsed columns to a subset of tenor labels.
 */
export function parseTreasuryYieldCsv(
  csv: string,
  allowedLabels?: ReadonlySet<string>,
): UsTreasuryRow[] {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) return [];
  const headers = splitCsvRow(lines[0]!);
  const dateIdx = headers.findIndex((h) => h.toLowerCase() === "date");
  if (dateIdx < 0) return [];

  const colMap = US_TREASURY_TENORS.filter((t) => !allowedLabels || allowedLabels.has(t.label))
    .map((t) => ({
      label: t.label,
      idx: headers.findIndex((h) => h.toLowerCase() === t.col.toLowerCase()),
    }))
    .filter((c) => c.idx >= 0);

  const rows: UsTreasuryRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvRow(lines[i]!);
    const iso = parseUsDate(cells[dateIdx] ?? "");
    if (!iso) continue;
    const rates: Partial<Record<UsTreasuryTenorLabel, number>> = {};
    for (const c of colMap) {
      const n = Number(cells[c.idx]);
      if (Number.isFinite(n) && n > 0) rates[c.label] = n;
    }
    if (Object.keys(rates).length > 0) rows.push({ date: iso, rates });
  }
  return rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

const DEFAULT_TTL_MS = 10 * 60_000;
const treasuryCache = new Map<number, { at: number; rows: UsTreasuryRow[] }>();
const inflightTreasury = new Map<number, Promise<UsTreasuryRow[]>>();

export function clearTreasuryCache(): void {
  treasuryCache.clear();
  inflightTreasury.clear();
}

/**
 * Fetches US Treasury daily yield curve rows (newest-first) with TTL caching and
 * in-flight deduplication across MACRO, CREDIT, DCF, and FX screens.
 * Falls back from `year` to `year - 1` when the current year has no rows yet (e.g. early January).
 */
export function fetchTreasuryCsvRows(
  year = new Date().getUTCFullYear(),
  opts: { ttlMs?: number; force?: boolean } = {},
): Promise<UsTreasuryRow[]> {
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  if (!opts.force) {
    const hit = treasuryCache.get(year);
    if (hit && Date.now() - hit.at <= ttlMs) {
      return Promise.resolve(hit.rows);
    }
    const existing = inflightTreasury.get(year);
    if (existing) return existing;
  }

  const promise = (async (): Promise<UsTreasuryRow[]> => {
    try {
      const platform = getPlatform();
      for (const y of [year, year - 1]) {
        const path = `/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${y}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${y}&page&_format=csv`;
        const res = await platform.external("treasury", path);
        if (res.status >= 200 && res.status < 300) {
          const parsed = parseTreasuryYieldCsv(res.body);
          if (parsed.length > 0) {
            treasuryCache.set(year, { at: Date.now(), rows: parsed });
            return parsed;
          }
        }
      }
      return [];
    } finally {
      inflightTreasury.delete(year);
    }
  })();

  inflightTreasury.set(year, promise);
  return promise;
}
