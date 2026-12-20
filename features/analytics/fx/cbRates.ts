import { dbGet, dbPutMany, hasIndexedDb } from "@shared/local/db";
import { getPlatform } from "@shared/platform";

export const G5_CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CAD"] as const;
export type G5Currency = (typeof G5_CURRENCIES)[number];

export const OPTIONAL_FRED_CURRENCIES = ["CHF", "AUD", "NZD", "SEK", "NOK"] as const;
export type RateCurrency = G5Currency | (typeof OPTIONAL_FRED_CURRENCIES)[number];

export interface SovereignTenorDef {
  label: string;
  years: number;
}

export const CURVE_TENORS: readonly SovereignTenorDef[] = [
  { label: "1M", years: 1 / 12 },
  { label: "2M", years: 2 / 12 },
  { label: "3M", years: 0.25 },
  { label: "6M", years: 0.5 },
  { label: "1Y", years: 1 },
  { label: "2Y", years: 2 },
  { label: "3Y", years: 3 },
  { label: "4Y", years: 4 },
  { label: "5Y", years: 5 },
  { label: "6Y", years: 6 },
  { label: "7Y", years: 7 },
  { label: "8Y", years: 8 },
  { label: "9Y", years: 9 },
  { label: "10Y", years: 10 },
  { label: "15Y", years: 15 },
  { label: "20Y", years: 20 },
  { label: "25Y", years: 25 },
  { label: "30Y", years: 30 },
  { label: "40Y", years: 40 },
] as const;

export const TENOR_YEARS: Readonly<Record<string, number>> = Object.fromEntries(
  CURVE_TENORS.map((t) => [t.label, t.years]),
);

export interface CurveObservation {
  date: string; // YYYY-MM-DD
  rates: Partial<Record<string, number>>; // percent e.g. 4.25
}

export interface SovereignCurveSnapshot {
  currency: RateCurrency;
  source: string;
  policyLabel: string;
  policyRate: number | null;
  policyDate: string | null;
  asOf: string | null; // YYYY-MM-DD
  rates: Partial<Record<string, number>>;
  /** Newest-first daily observations when available (used for rate diff history & 1M shift). */
  history: CurveObservation[];
  fetchedAt: string; // ISO UTC
  partial: boolean;
  error: string | null;
}

const CACHE_TTL_MS = 2 * 60 * 60_000; // 2 hours
const memCache = new Map<string, { at: number; value: SovereignCurveSnapshot }>();

export function clearCbRatesCache(): void {
  memCache.clear();
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseFinite(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const cleaned = raw.replace(/^"|"$/g, "").trim();
  if (!cleaned || cleaned === "." || cleaned === "-" || cleaned.toLowerCase() === "n/a" || cleaned.toLowerCase() === "nd") {
    return null;
  }
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function sortNewestFirst(rows: CurveObservation[]): CurveObservation[] {
  return rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** Parses YYYY-MM-DD, YYYY/M/D, MM/DD/YYYY (US), or DD Mon YYYY (BoE IADB) into ISO YYYY-MM-DD. */
function parseIsoDate(raw: string): string | null {
  const s = raw.replace(/^"|"$/g, "").trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const ymd = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s);
  if (ymd) return `${ymd[1]}-${pad2(Number(ymd[2]))}-${pad2(Number(ymd[3]))}`;
  return null;
}

function parseUsDate(raw: string): string | null {
  const s = raw.replace(/^"|"$/g, "").trim();
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  if (!m) return null;
  return `${m[3]}-${m[1]}-${m[2]}`;
}

const MONTHS: Readonly<Record<string, string>> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

function parseBoeDate(raw: string): string | null {
  const s = raw.replace(/^"|"$/g, "").trim();
  const iso = parseIsoDate(s);
  if (iso) return iso;
  // e.g. "15 Dec 2026" or "15 Dec 26" or "02 Jan 26"
  const m = /^(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\s+(\d{2}|\d{4})$/.exec(s);
  if (m) {
    const mon = MONTHS[m[2]!.toLowerCase()];
    if (!mon) return null;
    const yr = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
    return `${yr}-${mon}-${pad2(Number(m[1]))}`;
  }
  // e.g. "15/12/2026" (UK dd/mm/yyyy)
  const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (dmy) return `${dmy[3]}-${pad2(Number(dmy[2]))}-${pad2(Number(dmy[1]))}`;
  return null;
}

async function readCache(ccy: RateCurrency): Promise<SovereignCurveSnapshot | null> {
  const mem = memCache.get(ccy);
  if (mem && Date.now() - mem.at <= CACHE_TTL_MS) return mem.value;
  if (!hasIndexedDb()) return null;
  try {
    const row = await dbGet<{ key: string; text: string }>("blobs", `fx/rates/${ccy}.json`);
    if (!row?.text) return null;
    const parsed = JSON.parse(row.text) as { at: number; value: SovereignCurveSnapshot };
    if (parsed && typeof parsed.at === "number" && Date.now() - parsed.at <= CACHE_TTL_MS && parsed.value) {
      memCache.set(ccy, parsed);
      return parsed.value;
    }
  } catch {
    // Ignore IDB read issues and refetch.
  }
  return null;
}

async function writeCache(ccy: RateCurrency, value: SovereignCurveSnapshot): Promise<void> {
  const entry = { at: Date.now(), value };
  memCache.set(ccy, entry);
  if (!hasIndexedDb()) return;
  try {
    await dbPutMany("blobs", [{ key: `fx/rates/${ccy}.json`, text: JSON.stringify(entry) }]);
  } catch {
    // Cache persistence is best-effort.
  }
}

// ----------------------------------------------------------------- 1. USD (US Treasury)

const TREASURY_COLS = [
  { col: "1 Mo", label: "1M" },
  { col: "2 Mo", label: "2M" },
  { col: "3 Mo", label: "3M" },
  { col: "6 Mo", label: "6M" },
  { col: "1 Yr", label: "1Y" },
  { col: "2 Yr", label: "2Y" },
  { col: "3 Yr", label: "3Y" },
  { col: "5 Yr", label: "5Y" },
  { col: "7 Yr", label: "7Y" },
  { col: "10 Yr", label: "10Y" },
  { col: "20 Yr", label: "20Y" },
  { col: "30 Yr", label: "30Y" },
] as const;

/** Parses US Treasury daily yield curve CSV (newest-first). */
export function parseUsdTreasuryCsv(csv: string): CurveObservation[] {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) return [];
  const headers = splitCsvLine(lines[0]!);
  const dateIdx = headers.findIndex((h) => h.toLowerCase() === "date");
  if (dateIdx < 0) return [];
  const colMap = TREASURY_COLS.map((t) => ({
    label: t.label,
    idx: headers.findIndex((h) => h.toLowerCase() === t.col.toLowerCase()),
  })).filter((c) => c.idx >= 0);

  const out: CurveObservation[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]!);
    const iso = parseUsDate(cells[dateIdx] ?? "");
    if (!iso) continue;
    const rates: Partial<Record<string, number>> = {};
    for (const c of colMap) {
      const n = parseFinite(cells[c.idx]);
      if (n !== null && n > 0) rates[c.label] = n;
    }
    if (Object.keys(rates).length > 0) out.push({ date: iso, rates });
  }
  return sortNewestFirst(out);
}

async function fetchUsdCurve(): Promise<SovereignCurveSnapshot> {
  const platform = getPlatform();
  const year = new Date().getUTCFullYear();
  let rows: CurveObservation[] = [];
  let lastErr: string | null = null;

  for (const y of [year, year - 1]) {
    try {
      const path = `/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${y}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${y}&page&_format=csv`;
      const res = await platform.external("treasury", path);
      if (res.status >= 200 && res.status < 300) {
        const parsed = parseUsdTreasuryCsv(res.body);
        if (parsed.length > 0) {
          rows = parsed;
          break;
        }
      } else {
        lastErr = `US Treasury returned HTTP ${res.status}`;
      }
    } catch (e) {
      lastErr = e instanceof Error ? e.message : "Network error reaching US Treasury";
    }
  }

  const latest = rows[0] ?? null;
  const policyRate = latest?.rates["1M"] ?? latest?.rates["3M"] ?? null;
  return {
    currency: "USD",
    source: "US Treasury Daily Par Yield Curve",
    policyLabel: "1M Bill Proxy",
    policyRate,
    policyDate: latest?.date ?? null,
    asOf: latest?.date ?? null,
    rates: latest?.rates ?? {},
    history: rows,
    fetchedAt: new Date().toISOString(),
    partial: false,
    error: latest ? null : (lastErr ?? "No US Treasury yield data returned."),
  };
}

// ----------------------------------------------------------------- 2. EUR (ECB)

export const ECB_TENORS = ["3M", "6M", "1Y", "2Y", "3Y", "5Y", "7Y", "10Y", "20Y", "30Y"] as const;

export interface EcbObs {
  date: string;
  value: number;
}

/** Parses ECB SDMX CSV (`format=csvdata`) into newest-first `{ date, value }` observations. */
export function parseEcbCsv(csv: string): EcbObs[] {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) return [];
  const headers = splitCsvLine(lines[0]!);
  const dateIdx = headers.findIndex((h) => h.toUpperCase() === "TIME_PERIOD");
  const valIdx = headers.findIndex((h) => h.toUpperCase() === "OBS_VALUE");
  if (dateIdx < 0 || valIdx < 0) return [];

  const byDate = new Map<string, number>();
  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]!);
    const date = parseIsoDate(cells[dateIdx] ?? "");
    const value = parseFinite(cells[valIdx]);
    if (!date || value === null) continue;
    byDate.set(date, value);
  }
  return [...byDate.entries()]
    .map(([date, value]) => ({ date, value }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

async function fetchEurCurve(): Promise<SovereignCurveSnapshot> {
  const platform = getPlatform();
  const settled = await Promise.allSettled([
    ...ECB_TENORS.map(async (tenor) => {
      const path = `/service/data/YC/B.U2.EUR.4F.G_N_A.SV_C_YM.SR_${tenor}?lastNObservations=5&format=csvdata`;
      const res = await platform.external("ecb", path);
      if (res.status < 200 || res.status >= 300) throw new Error(`ECB ${tenor} HTTP ${res.status}`);
      return { tenor, obs: parseEcbCsv(res.body) };
    }),
    (async () => {
      const path = "/service/data/FM/B.U2.EUR.4F.KR.DFR.LEV?lastNObservations=5&format=csvdata";
      const res = await platform.external("ecb", path);
      if (res.status < 200 || res.status >= 300) throw new Error(`ECB DFR HTTP ${res.status}`);
      return parseEcbCsv(res.body);
    })(),
  ]);

  const byDate = new Map<string, Partial<Record<string, number>>>();
  let failures = 0;

  for (let i = 0; i < ECB_TENORS.length; i++) {
    const r = settled[i]!;
    if (r.status === "fulfilled") {
      const { tenor, obs } = r.value as { tenor: string; obs: EcbObs[] };
      if (obs.length === 0) failures++;
      for (const o of obs) {
        const cur = byDate.get(o.date) ?? {};
        cur[tenor] = o.value;
        byDate.set(o.date, cur);
      }
    } else {
      failures++;
    }
  }

  const dfrRes = settled[ECB_TENORS.length];
  const dfrObs = dfrRes && dfrRes.status === "fulfilled" ? (dfrRes.value as EcbObs[]) : [];
  const policyRate = dfrObs[0]?.value ?? null;
  const policyDate = dfrObs[0]?.date ?? null;

  const history = sortNewestFirst([...byDate.entries()].map(([date, rates]) => ({ date, rates })));
  const latest = history[0] ?? null;

  // Carry forward any tenor whose latest observation is from an earlier recent date.
  const mergedLatest: Partial<Record<string, number>> = {};
  for (const obs of history) {
    for (const [k, v] of Object.entries(obs.rates)) {
      if (mergedLatest[k] === undefined && v !== undefined) mergedLatest[k] = v;
    }
  }

  const okCount = Object.keys(mergedLatest).length;
  return {
    currency: "EUR",
    source: "ECB Euro Area AAA Yield Curve (SDMX)",
    policyLabel: "ECB Deposit Facility",
    policyRate,
    policyDate,
    asOf: latest?.date ?? policyDate,
    rates: mergedLatest,
    history,
    fetchedAt: new Date().toISOString(),
    partial: okCount > 0 && (failures > 0 || policyRate === null),
    error: okCount === 0 && policyRate === null ? "Could not load ECB Euro Area curve." : null,
  };
}

// ----------------------------------------------------------------- 3. GBP (Bank of England IADB)

const BOE_SERIES_TENOR: Readonly<Record<string, string>> = {
  IUDSNZC: "5Y",
  IUDMNZC: "10Y",
  IUDLNZC: "20Y",
  IUDMNLG: "20Y",
};

const BOE_SERIES_FALLBACK_TENOR: Readonly<Record<string, string>> = {
  IUDMNPY: "10Y",
  IUDLNPY: "20Y",
};

export interface ParsedBoeCsv {
  history: CurveObservation[];
  policyRate: number | null;
  policyDate: string | null;
  seriesPresent: string[];
}

/**
 * Parses Bank of England IADB CSV dynamically by column header.
 * Handles absent, empty, or renamed series codes without throwing.
 */
export function parseBoeCsv(csv: string): ParsedBoeCsv {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  const headerIdx = lines.findIndex((l) => {
    const first = splitCsvLine(l)[0]?.toUpperCase() ?? "";
    return first === "DATE" || first.includes("DATE");
  });
  if (headerIdx < 0 || headerIdx >= lines.length - 1) {
    return { history: [], policyRate: null, policyDate: null, seriesPresent: [] };
  }

  const headers = splitCsvLine(lines[headerIdx]!).map((h) => h.trim().toUpperCase());
  const dateCol = headers.findIndex((h) => h === "DATE" || h.includes("DATE"));
  const bankRateCol = headers.findIndex((h) => h === "IUDBEDR");

  const primaryCols: { idx: number; tenor: string; code: string }[] = [];
  const fallbackCols: { idx: number; tenor: string; code: string }[] = [];
  const seriesPresent: string[] = [];

  headers.forEach((h, idx) => {
    if (idx === dateCol) return;
    if (h === "IUDBEDR") {
      seriesPresent.push(h);
      return;
    }
    const primary = BOE_SERIES_TENOR[h];
    if (primary) {
      primaryCols.push({ idx, tenor: primary, code: h });
      seriesPresent.push(h);
      return;
    }
    const fb = BOE_SERIES_FALLBACK_TENOR[h];
    if (fb) {
      fallbackCols.push({ idx, tenor: fb, code: h });
      seriesPresent.push(h);
    }
  });

  const history: CurveObservation[] = [];
  let policyRate: number | null = null;
  let policyDate: string | null = null;

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]!);
    const date = parseBoeDate(cells[dateCol] ?? "");
    if (!date) continue;

    if (bankRateCol >= 0) {
      const br = parseFinite(cells[bankRateCol]);
      if (br !== null && (policyDate === null || date >= policyDate)) {
        policyRate = br;
        policyDate = date;
      }
    }

    const rates: Partial<Record<string, number>> = {};
    for (const c of primaryCols) {
      const v = parseFinite(cells[c.idx]);
      if (v !== null) rates[c.tenor] = v;
    }
    for (const c of fallbackCols) {
      if (rates[c.tenor] !== undefined) continue;
      const v = parseFinite(cells[c.idx]);
      if (v !== null) rates[c.tenor] = v;
    }
    if (Object.keys(rates).length > 0) history.push({ date, rates });
  }

  return {
    history: sortNewestFirst(history),
    policyRate,
    policyDate,
    seriesPresent,
  };
}

async function fetchGbpCurve(): Promise<SovereignCurveSnapshot> {
  const path =
    "/boeapps/database/_iadb-fromshowcolumns.asp?csv.x=yes&Datefrom=01/Jan/2026&Dateto=now&SeriesCodes=IUDBEDR,IUDMNZC,IUDMNPY,IUDMNLG&CSVF=TN&UsingCodes=Y&VPD=Y&VFD=N";
  let err: string | null;
  try {
    const res = await getPlatform().external("boe", path);
    if (res.status < 200 || res.status >= 300) {
      err = `Bank of England returned HTTP ${res.status}`;
    } else {
      const parsed = parseBoeCsv(res.body);
      const merged: Partial<Record<string, number>> = {};
      for (const obs of parsed.history) {
        for (const [k, v] of Object.entries(obs.rates)) {
          if (merged[k] === undefined && v !== undefined) merged[k] = v;
        }
      }
      const okTenors = Object.keys(merged).length;
      if (parsed.policyRate !== null || okTenors > 0) {
        return {
          currency: "GBP",
          source: "Bank of England IADB (Bank Rate & Gilts)",
          policyLabel: "BoE Bank Rate",
          policyRate: parsed.policyRate,
          policyDate: parsed.policyDate,
          asOf: parsed.history[0]?.date ?? parsed.policyDate,
          rates: merged,
          history: parsed.history,
          fetchedAt: new Date().toISOString(),
          partial: okTenors < 2 || parsed.policyRate === null,
          error: null,
        };
      }
      err = "BoE IADB returned no parseable rows.";
    }
  } catch (e) {
    err = e instanceof Error ? e.message : "Network error reaching Bank of England";
  }

  return {
    currency: "GBP",
    source: "Bank of England IADB (Bank Rate & Gilts)",
    policyLabel: "BoE Bank Rate",
    policyRate: null,
    policyDate: null,
    asOf: null,
    rates: {},
    history: [],
    fetchedAt: new Date().toISOString(),
    partial: false,
    error: err,
  };
}

// ----------------------------------------------------------------- 4. JPY (MOF-JP JGB)

/** Parses Japan Ministry of Finance `jgbcme.csv` (1Y..40Y) into newest-first observations. */
export function parseMofJpCsv(csv: string): CurveObservation[] {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  const headerIdx = lines.findIndex((l) => {
    const cells = splitCsvLine(l);
    return cells[0]?.toLowerCase() === "date" && cells.some((c) => /^\d+Y$/i.test(c));
  });
  if (headerIdx < 0 || headerIdx >= lines.length - 1) return [];

  const headers = splitCsvLine(lines[headerIdx]!).map((h) => h.trim().toUpperCase());
  const colMap = headers
    .map((h, idx) => ({ label: h, idx }))
    .filter((c) => c.idx > 0 && /^\d+Y$/.test(c.label) && TENOR_YEARS[c.label] !== undefined);

  const out: CurveObservation[] = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]!);
    const date = parseIsoDate(cells[0] ?? "");
    if (!date) continue;
    const rates: Partial<Record<string, number>> = {};
    for (const c of colMap) {
      const v = parseFinite(cells[c.idx]);
      if (v !== null) rates[c.label] = v;
    }
    if (Object.keys(rates).length > 0) out.push({ date, rates });
  }
  return sortNewestFirst(out);
}

async function fetchJpyCurve(): Promise<SovereignCurveSnapshot> {
  let err: string | null;
  try {
    const res = await getPlatform().external("mof-jp", "/english/policy/jgbs/reference/interest_rate/jgbcme.csv");
    if (res.status < 200 || res.status >= 300) {
      err = `MOF-JP returned HTTP ${res.status}`;
    } else {
      const rows = parseMofJpCsv(res.body);
      const latest = rows[0] ?? null;
      if (latest) {
        return {
          currency: "JPY",
          source: "Japan MOF JGB Benchmark Curve",
          policyLabel: "1Y JGB Proxy",
          policyRate: latest.rates["1Y"] ?? null,
          policyDate: latest.date,
          asOf: latest.date,
          rates: latest.rates,
          history: rows,
          fetchedAt: new Date().toISOString(),
          partial: false,
          error: null,
        };
      }
      err = "MOF-JP CSV returned no parseable JGB rows.";
    }
  } catch (e) {
    err = e instanceof Error ? e.message : "Network error reaching Japan MOF";
  }

  return {
    currency: "JPY",
    source: "Japan MOF JGB Benchmark Curve",
    policyLabel: "1Y JGB Proxy",
    policyRate: null,
    policyDate: null,
    asOf: null,
    rates: {},
    history: [],
    fetchedAt: new Date().toISOString(),
    partial: false,
    error: err,
  };
}

// ----------------------------------------------------------------- 5. CAD (Bank of Canada Valet)

const BOC_SERIES_MAP: Readonly<Record<string, string>> = {
  "BD.CDN.2YR.DQ.YLD": "2Y",
  "BD.CDN.3YR.DQ.YLD": "3Y",
  "BD.CDN.5YR.DQ.YLD": "5Y",
  "BD.CDN.7YR.DQ.YLD": "7Y",
  "BD.CDN.10YR.DQ.YLD": "10Y",
  "BD.CDN.LONG.DQ.YLD": "30Y",
  "TB.CDN.3M.DQ.YLD": "3M",
  "TB.CDN.6M.DQ.YLD": "6M",
  "TB.CDN.1Y.DQ.YLD": "1Y",
};

interface BocValetPayload {
  observations?: Array<Record<string, { v?: string | number } | string>>;
}

/** Parses Bank of Canada Valet `bond_yields_benchmark` JSON into newest-first observations. */
export function parseBocYieldsJson(raw: unknown): CurveObservation[] {
  const obs = (raw as BocValetPayload | null)?.observations ?? [];
  const out: CurveObservation[] = [];
  for (const row of obs) {
    const rawDate = typeof row["d"] === "string" ? row["d"] : "";
    const date = parseIsoDate(rawDate);
    if (!date) continue;
    const rates: Partial<Record<string, number>> = {};
    for (const [key, cell] of Object.entries(row)) {
      if (key === "d") continue;
      const tenor = BOC_SERIES_MAP[key];
      if (!tenor) continue;
      const valStr = typeof cell === "string" ? cell : cell?.v !== undefined ? String(cell.v) : undefined;
      const n = parseFinite(valStr);
      if (n !== null) rates[tenor] = n;
    }
    if (Object.keys(rates).length > 0) out.push({ date, rates });
  }
  return sortNewestFirst(out);
}

/** Parses Bank of Canada Valet single-series policy rate JSON (e.g. V39079). */
export function parseBocPolicyJson(raw: unknown, seriesCode = "V39079"): { rate: number | null; date: string | null } {
  const obs = (raw as BocValetPayload | null)?.observations ?? [];
  const parsed: { date: string; value: number }[] = [];
  for (const row of obs) {
    const rawDate = typeof row["d"] === "string" ? row["d"] : "";
    const date = parseIsoDate(rawDate);
    const cell = row[seriesCode];
    const valStr = typeof cell === "string" ? cell : cell?.v !== undefined ? String(cell.v) : undefined;
    const value = parseFinite(valStr);
    if (date && value !== null) parsed.push({ date, value });
  }
  parsed.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { rate: parsed[0]?.value ?? null, date: parsed[0]?.date ?? null };
}

async function fetchCadCurve(): Promise<SovereignCurveSnapshot> {
  const platform = getPlatform();
  const [yieldRes, policyRes] = await Promise.allSettled([
    platform.external("boc", "/valet/observations/group/bond_yields_benchmark/json?recent=25"),
    platform.external("boc", "/valet/observations/V39079/json?recent=10"),
  ]);

  let history: CurveObservation[] = [];
  let policyRate: number | null = null;
  let policyDate: string | null = null;
  let err: string | null = null;

  if (yieldRes.status === "fulfilled" && yieldRes.value.status >= 200 && yieldRes.value.status < 300) {
    try {
      history = parseBocYieldsJson(JSON.parse(yieldRes.value.body));
    } catch {
      err = "BoC benchmark yields JSON was malformed.";
    }
  } else {
    err = yieldRes.status === "fulfilled" ? `BoC yields HTTP ${yieldRes.value.status}` : "Network error reaching Bank of Canada";
  }

  if (policyRes.status === "fulfilled" && policyRes.value.status >= 200 && policyRes.value.status < 300) {
    try {
      const p = parseBocPolicyJson(JSON.parse(policyRes.value.body));
      policyRate = p.rate;
      policyDate = p.date;
    } catch {
      // Optional policy leg failure leaves curve intact.
    }
  }

  const latest = history[0] ?? null;
  const hasAny = Boolean(latest) || policyRate !== null;
  return {
    currency: "CAD",
    source: "Bank of Canada Valet API",
    policyLabel: "BoC Overnight Target",
    policyRate,
    policyDate,
    asOf: latest?.date ?? policyDate,
    rates: latest?.rates ?? {},
    history,
    fetchedAt: new Date().toISOString(),
    partial: hasAny && (!latest || policyRate === null),
    error: hasAny ? null : (err ?? "Could not load Bank of Canada rates."),
  };
}

// ----------------------------------------------------------------- 6. Optional FRED (CHF/AUD/NZD/SEK/NOK)

const FRED_FX_MAP: Readonly<Record<(typeof OPTIONAL_FRED_CURRENCIES)[number], { r3m: string; r10y: string; label: string }>> = {
  CHF: { r3m: "IR3TIB01CHM156N", r10y: "IRLTLT01CHM156N", label: "Swiss OECD" },
  AUD: { r3m: "IR3TIB01AUM156N", r10y: "IRLTLT01AUM156N", label: "Australia OECD" },
  NZD: { r3m: "IR3TIB01NZM156N", r10y: "IRLTLT01NZM156N", label: "New Zealand OECD" },
  SEK: { r3m: "IR3TIB01SEM156N", r10y: "IRLTLT01SEM156N", label: "Sweden OECD" },
  NOK: { r3m: "IR3TIB01NOM156N", r10y: "IRLTLT01NOM156N", label: "Norway OECD" },
};

async function fetchFredSeriesLatest(seriesId: string): Promise<{ date: string; value: number } | null> {
  const res = await getPlatform().external(
    "fred",
    `/fred/series/observations?series_id=${encodeURIComponent(seriesId)}&sort_order=desc&limit=6&file_type=json`,
  );
  if (res.status < 200 || res.status >= 300) return null;
  const json = JSON.parse(res.body) as { observations?: { date?: string; value?: string }[] };
  for (const o of json.observations ?? []) {
    const v = parseFinite(o.value);
    const d = o.date ? parseIsoDate(o.date) : null;
    if (d && v !== null) return { date: d, value: v };
  }
  return null;
}

async function fetchOptionalFredCurve(ccy: (typeof OPTIONAL_FRED_CURRENCIES)[number]): Promise<SovereignCurveSnapshot | null> {
  const meta = FRED_FX_MAP[ccy];
  try {
    const [r3m, r10y] = await Promise.allSettled([fetchFredSeriesLatest(meta.r3m), fetchFredSeriesLatest(meta.r10y)]);
    const v3 = r3m.status === "fulfilled" ? r3m.value : null;
    const v10 = r10y.status === "fulfilled" ? r10y.value : null;
    if (!v3 && !v10) return null;
    const rates: Partial<Record<string, number>> = {};
    if (v3) rates["3M"] = v3.value;
    if (v10) rates["10Y"] = v10.value;
    const asOf = v10?.date ?? v3?.date ?? null;
    return {
      currency: ccy,
      source: `FRED (${meta.label})`,
      policyLabel: "3M Interbank Proxy",
      policyRate: v3?.value ?? null,
      policyDate: v3?.date ?? null,
      asOf,
      rates,
      history: asOf ? [{ date: asOf, rates }] : [],
      fetchedAt: new Date().toISOString(),
      partial: !v3 || !v10,
      error: null,
    };
  } catch {
    return null;
  }
}

// ----------------------------------------------------------------- Public fetchers

async function fetchSingleG5(ccy: G5Currency, force: boolean): Promise<SovereignCurveSnapshot> {
  if (!force) {
    const cached = await readCache(ccy);
    if (cached && !cached.error) return cached;
  }
  let snap: SovereignCurveSnapshot;
  switch (ccy) {
    case "USD": snap = await fetchUsdCurve(); break;
    case "EUR": snap = await fetchEurCurve(); break;
    case "GBP": snap = await fetchGbpCurve(); break;
    case "JPY": snap = await fetchJpyCurve(); break;
    case "CAD": snap = await fetchCadCurve(); break;
  }
  if (!snap.error) await writeCache(ccy, snap);
  return snap;
}

/**
 * Loads G5 sovereign yield curves (USD, EUR, GBP, JPY, CAD) with 2h IndexedDB caching,
 * plus optional FRED enrichment for CHF/AUD/NZD/SEK/NOK when a FRED key is configured.
 * Individual endpoint errors degrade gracefully and never reject the batch.
 */
export async function fetchAllSovereignCurves(force = false): Promise<{
  curves: Partial<Record<RateCurrency, SovereignCurveSnapshot>>;
  fredConfigured: boolean;
}> {
  const curves: Partial<Record<RateCurrency, SovereignCurveSnapshot>> = {};
  const g5Results = await Promise.allSettled(G5_CURRENCIES.map((c) => fetchSingleG5(c, force)));
  G5_CURRENCIES.forEach((ccy, i) => {
    const r = g5Results[i]!;
    if (r.status === "fulfilled") {
      curves[ccy] = r.value;
    } else {
      curves[ccy] = {
        currency: ccy,
        source: ccy,
        policyLabel: "Policy Rate",
        policyRate: null,
        policyDate: null,
        asOf: null,
        rates: {},
        history: [],
        fetchedAt: new Date().toISOString(),
        partial: false,
        error: "Failed to load sovereign curve.",
      };
    }
  });

  let fredConfigured: boolean;
  try {
    const status = await getPlatform().externalStatus();
    fredConfigured = Boolean(status.fred);
  } catch {
    fredConfigured = false;
  }

  if (fredConfigured) {
    const fredResults = await Promise.allSettled(
      OPTIONAL_FRED_CURRENCIES.map(async (ccy) => {
        if (!force) {
          const cached = await readCache(ccy);
          if (cached && !cached.error) return cached;
        }
        const fetched = await fetchOptionalFredCurve(ccy);
        if (fetched) await writeCache(ccy, fetched);
        return fetched;
      }),
    );
    OPTIONAL_FRED_CURRENCIES.forEach((ccy, i) => {
      const r = fredResults[i]!;
      if (r.status === "fulfilled" && r.value) curves[ccy] = r.value;
    });
  }

  return { curves, fredConfigured };
}
