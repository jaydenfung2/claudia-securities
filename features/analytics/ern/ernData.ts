import { getPlatform } from "@shared/platform";
import type { EarningsCalendarRow, EarningsForecastRow, EarningsSurpriseRow } from "./types";

const numOrNull = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const cleaned = v.replace(/[$,%\s,]/g, "").trim();
    if (cleaned === "" || cleaned === "--" || cleaned === "N/A" || cleaned === "n/a") return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

function normaliseDate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (mdy) return `${mdy[3]}-${mdy[1]!.padStart(2, "0")}-${mdy[2]!.padStart(2, "0")}`;
  return null;
}

function cleanUsSymbol(symbol: string): string | null {
  const s = symbol.trim().toUpperCase();
  if (!s || /[:/\s]/.test(s) || !/^[A-Z0-9.-]{1,10}$/.test(s)) return null;
  return s;
}

/** Parses Nasdaq /api/company/:symbol/earnings-surprise JSON response. */
export function parseEarningsSurprise(raw: unknown): EarningsSurpriseRow[] {
  const data = (raw as { data?: { earningsSurpriseTable?: { rows?: unknown[] } } } | null)?.data;
  const rows = data?.earningsSurpriseTable?.rows;
  if (!Array.isArray(rows)) return [];

  const out: EarningsSurpriseRow[] = [];
  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const fiscalQuarter = String(r["fiscalQtrEnd"] ?? r["fiscalQuarter"] ?? "").trim();
    if (!fiscalQuarter) continue;
    const epsActual = numOrNull(r["eps"] ?? r["actual"]);
    const epsForecast = numOrNull(r["consensusForecast"] ?? r["estimate"]);
    const rawPct = numOrNull(r["percentageSurprise"]);
    const derivedPct =
      rawPct !== null
        ? rawPct
        : epsActual !== null && epsForecast !== null && epsForecast !== 0
          ? ((epsActual - epsForecast) / Math.abs(epsForecast)) * 100
          : null;
    out.push({
      fiscalQuarter,
      dateReported: normaliseDate(r["dateReported"]),
      epsActual,
      epsForecast,
      surprisePct: derivedPct,
      numEstimates: numOrNull(r["noOfEsts"] ?? r["numEstimates"]),
    });
  }
  return out;
}

/** Parses Nasdaq /api/analyst/:symbol/earnings-forecast JSON response. */
export function parseEarningsForecast(raw: unknown): EarningsForecastRow[] {
  const data = (raw as {
    data?: {
      quarterlyForecast?: { rows?: unknown[] };
      yearlyForecast?: { rows?: unknown[] };
    };
  } | null)?.data;
  if (!data) return [];

  const mapRows = (rows: unknown[] | undefined, cadence: "quarterly" | "yearly"): EarningsForecastRow[] => {
    if (!Array.isArray(rows)) return [];
    const out: EarningsForecastRow[] = [];
    for (const item of rows) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const fiscalEnd = String(r["fiscalEnd"] ?? "").trim();
      if (!fiscalEnd) continue;
      out.push({
        fiscalEnd,
        consensusEps: numOrNull(r["consensusEPSForecast"]),
        highEps: numOrNull(r["highEPSForecast"]),
        lowEps: numOrNull(r["lowEPSForecast"]),
        numEstimates: numOrNull(r["noOfEstimates"]),
        numUp: numOrNull(r["up"]),
        numDown: numOrNull(r["down"]),
        cadence,
      });
    }
    return out;
  };

  return [
    ...mapRows(data.quarterlyForecast?.rows, "quarterly"),
    ...mapRows(data.yearlyForecast?.rows, "yearly"),
  ];
}

/** Parses Nasdaq /api/calendar/earnings JSON response. */
export function parseEarningsCalendar(raw: unknown): EarningsCalendarRow[] {
  const rows = (raw as { data?: { rows?: unknown[] } } | null)?.data?.rows;
  if (!Array.isArray(rows)) return [];

  const out: EarningsCalendarRow[] = [];
  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const symbol = String(r["symbol"] ?? "").trim().toUpperCase();
    if (!symbol) continue;
    const rawTime = String(r["time"] ?? "").trim().toLowerCase();
    const time =
      rawTime === "time-pre-market" || rawTime === "bmo"
        ? "BMO"
        : rawTime === "time-after-hours" || rawTime === "amc"
          ? "AMC"
          : "TBD";
    out.push({
      symbol,
      name: String(r["name"] ?? symbol).trim(),
      time,
      marketCap: typeof r["marketCap"] === "string" && r["marketCap"].trim() ? r["marketCap"].trim() : null,
      fiscalQuarterEnding:
        typeof r["fiscalQuarterEnding"] === "string" && r["fiscalQuarterEnding"].trim()
          ? r["fiscalQuarterEnding"].trim()
          : null,
      epsForecast: numOrNull(r["epsForecast"]),
      numEstimates: numOrNull(r["noOfEsts"]),
      lastYearEps: numOrNull(r["lastYearEPS"]),
      lastYearRptDt: normaliseDate(r["lastYearRptDt"]),
    });
  }
  return out;
}

/** Fetches historical EPS surprises from Nasdaq public API; returns [] on errors or non-US symbols. */
export async function fetchEarningsSurprise(symbol: string): Promise<EarningsSurpriseRow[]> {
  const clean = cleanUsSymbol(symbol);
  if (!clean) return [];
  try {
    const res = await getPlatform().external("nasdaq-api", `/api/company/${encodeURIComponent(clean)}/earnings-surprise`);
    if (res.status < 200 || res.status >= 300) return [];
    return parseEarningsSurprise(JSON.parse(res.body));
  } catch {
    return [];
  }
}

/** Fetches consensus quarterly and yearly EPS forecasts from Nasdaq public API; returns [] on error. */
export async function fetchEarningsForecast(symbol: string): Promise<EarningsForecastRow[]> {
  const clean = cleanUsSymbol(symbol);
  if (!clean) return [];
  try {
    const res = await getPlatform().external("nasdaq-api", `/api/analyst/${encodeURIComponent(clean)}/earnings-forecast`);
    if (res.status < 200 || res.status >= 300) return [];
    return parseEarningsForecast(JSON.parse(res.body));
  } catch {
    return [];
  }
}

/** Fetches US earnings calendar for a YYYY-MM-DD date from Nasdaq public API; returns [] on error. */
export async function fetchEarningsCalendar(date: string): Promise<EarningsCalendarRow[]> {
  const cleanDate = date.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) return [];
  try {
    const res = await getPlatform().external("nasdaq-api", `/api/calendar/earnings?date=${encodeURIComponent(cleanDate)}`);
    if (res.status < 200 || res.status >= 300) return [];
    return parseEarningsCalendar(JSON.parse(res.body));
  } catch {
    return [];
  }
}
