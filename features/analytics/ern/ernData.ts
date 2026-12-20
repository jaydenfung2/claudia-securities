import { fetchYahooEarningsCalendar, fetchYahooQuoteSummary, type YahooQuoteSummaryResult } from "@shared/market";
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

/** Parses Yahoo quoteSummary earningsHistory into newest-first EarningsSurpriseRow[]. */
export function parseYahooEarningsSurprise(summary: YahooQuoteSummaryResult | null | undefined): EarningsSurpriseRow[] {
  const history = summary?.earningsHistory?.history;
  if (!Array.isArray(history)) return [];
  const out: EarningsSurpriseRow[] = [];
  for (const h of history) {
    const fiscalQuarter = h.quarter?.fmt?.trim() ?? "";
    if (!fiscalQuarter) continue;
    const epsActual = typeof h.epsActual?.raw === "number" && Number.isFinite(h.epsActual.raw) ? h.epsActual.raw : null;
    const epsForecast = typeof h.epsEstimate?.raw === "number" && Number.isFinite(h.epsEstimate.raw) ? h.epsEstimate.raw : null;
    const rawPct =
      typeof h.surprisePercent?.raw === "number" && Number.isFinite(h.surprisePercent.raw)
        ? h.surprisePercent.raw * 100
        : null;
    const surprisePct =
      rawPct !== null
        ? rawPct
        : epsActual !== null && epsForecast !== null && epsForecast !== 0
          ? ((epsActual - epsForecast) / Math.abs(epsForecast)) * 100
          : null;
    out.push({
      fiscalQuarter,
      dateReported: normaliseDate(h.quarter?.fmt),
      epsActual,
      epsForecast,
      surprisePct,
      numEstimates: null,
    });
  }
  return out.reverse();
}

/** Parses Yahoo quoteSummary earningsTrend into quarterly and yearly EarningsForecastRow[]. */
export function parseYahooEarningsForecast(summary: YahooQuoteSummaryResult | null | undefined): EarningsForecastRow[] {
  const trend = summary?.earningsTrend?.trend;
  if (!Array.isArray(trend)) return [];
  const out: EarningsForecastRow[] = [];
  for (const item of trend) {
    const period = item.period?.trim() ?? "";
    const fiscalEnd = item.endDate?.trim() ?? period;
    if (!fiscalEnd) continue;
    const cadence: "quarterly" | "yearly" = period.endsWith("y") ? "yearly" : "quarterly";
    const est = item.earningsEstimate;
    const rev = item.epsRevisions;
    out.push({
      fiscalEnd,
      consensusEps: typeof est?.avg?.raw === "number" && Number.isFinite(est.avg.raw) ? est.avg.raw : null,
      highEps: typeof est?.high?.raw === "number" && Number.isFinite(est.high.raw) ? est.high.raw : null,
      lowEps: typeof est?.low?.raw === "number" && Number.isFinite(est.low.raw) ? est.low.raw : null,
      numEstimates:
        typeof est?.numberOfAnalysts?.raw === "number" && Number.isFinite(est.numberOfAnalysts.raw)
          ? est.numberOfAnalysts.raw
          : null,
      numUp: typeof rev?.upLast30days?.raw === "number" && Number.isFinite(rev.upLast30days.raw) ? rev.upLast30days.raw : null,
      numDown:
        typeof rev?.downLast30days?.raw === "number" && Number.isFinite(rev.downLast30days.raw)
          ? rev.downLast30days.raw
          : null,
      cadence,
    });
  }
  return out;
}

/** Parses Yahoo Finance v1/finance/visualization earnings JSON into EarningsCalendarRow[]. */
export function parseYahooEarningsCalendar(raw: unknown): EarningsCalendarRow[] {
  const doc = (raw as {
    finance?: { result?: { documents?: { columns?: { id?: string }[]; rows?: unknown[][] }[] }[] };
  } | null)?.finance?.result?.[0]?.documents?.[0];
  const rows = doc?.rows;
  if (!Array.isArray(rows)) return [];
  const colIds = (doc?.columns ?? []).map((c) => c.id ?? "");
  const idx = (name: string, fallback: number) => {
    const i = colIds.indexOf(name);
    return i >= 0 ? i : fallback;
  };
  const iSym = idx("ticker", 0);
  const iName = idx("companyshortname", 1);
  const iTime = idx("startdatetimetype", 3);
  const iEst = idx("epsestimate", 4);

  const out: EarningsCalendarRow[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const symbol = String(row[iSym] ?? "").trim().toUpperCase();
    if (!symbol) continue;
    const rawTime = String(row[iTime] ?? "").trim().toUpperCase();
    const time = rawTime === "BMO" ? "BMO" : rawTime === "AMC" ? "AMC" : "TBD";
    out.push({
      symbol,
      name: String(row[iName] ?? symbol).trim(),
      time,
      marketCap: null,
      fiscalQuarterEnding: null,
      epsForecast: numOrNull(row[iEst]),
      numEstimates: null,
      lastYearEps: null,
      lastYearRptDt: null,
    });
  }
  return out;
}

/** Fetches historical EPS surprises (Yahoo direct on desktop; Nasdaq with Yahoo fallback on web dev). */
export async function fetchEarningsSurprise(symbol: string): Promise<EarningsSurpriseRow[]> {
  const clean = cleanUsSymbol(symbol);
  if (!clean) return [];
  const platform = getPlatform();
  if (platform.kind === "app") {
    return parseYahooEarningsSurprise(await fetchYahooQuoteSummary(clean));
  }
  try {
    const res = await platform.external("nasdaq-api", `/api/company/${encodeURIComponent(clean)}/earnings-surprise`);
    if (res.status >= 200 && res.status < 300) {
      const rows = parseEarningsSurprise(JSON.parse(res.body));
      if (rows.length > 0) return rows;
    }
  } catch {
    // Fall through to Yahoo Finance.
  }
  return parseYahooEarningsSurprise(await fetchYahooQuoteSummary(clean));
}

/** Fetches consensus quarterly and yearly EPS forecasts (Yahoo direct on desktop; Nasdaq with Yahoo fallback on web dev). */
export async function fetchEarningsForecast(symbol: string): Promise<EarningsForecastRow[]> {
  const clean = cleanUsSymbol(symbol);
  if (!clean) return [];
  const platform = getPlatform();
  if (platform.kind === "app") {
    return parseYahooEarningsForecast(await fetchYahooQuoteSummary(clean));
  }
  try {
    const res = await platform.external("nasdaq-api", `/api/analyst/${encodeURIComponent(clean)}/earnings-forecast`);
    if (res.status >= 200 && res.status < 300) {
      const rows = parseEarningsForecast(JSON.parse(res.body));
      if (rows.length > 0) return rows;
    }
  } catch {
    // Fall through to Yahoo Finance.
  }
  return parseYahooEarningsForecast(await fetchYahooQuoteSummary(clean));
}

/** Fetches US earnings calendar for a YYYY-MM-DD date (Yahoo direct on desktop; Nasdaq with Yahoo fallback on web dev). */
export async function fetchEarningsCalendar(date: string): Promise<EarningsCalendarRow[]> {
  const cleanDate = date.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) return [];
  const platform = getPlatform();
  if (platform.kind === "app") {
    return parseYahooEarningsCalendar(await fetchYahooEarningsCalendar(cleanDate));
  }
  try {
    const res = await platform.external("nasdaq-api", `/api/calendar/earnings?date=${encodeURIComponent(cleanDate)}`);
    if (res.status >= 200 && res.status < 300) {
      const rows = parseEarningsCalendar(JSON.parse(res.body));
      if (rows.length > 0) return rows;
    }
  } catch {
    // Fall through to Yahoo Finance.
  }
  return parseYahooEarningsCalendar(await fetchYahooEarningsCalendar(cleanDate));
}
