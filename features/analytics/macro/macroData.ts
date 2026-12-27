import { fetchTreasuryCsvRows, parseTreasuryYieldCsv, US_TREASURY_TENORS } from "@shared/market";
import { getPlatform } from "@shared/platform";

export const TENORS = US_TREASURY_TENORS;

export interface YieldCurveDay {
  date: string; // YYYY-MM-DD
  rates: Partial<Record<string, number>>; // keyed by label e.g. "2Y", "10Y"
}

/** Parses US Treasury daily yield curve CSV into newest-first YieldCurveDay rows. */
export function parseTreasuryCsv(csv: string): YieldCurveDay[] {
  return parseTreasuryYieldCsv(csv);
}

/** Fetches the current year's US Treasury daily yield curve CSV (falling back to previous year in early Jan). */
export async function fetchTreasuryCurve(year = new Date().getUTCFullYear()): Promise<YieldCurveDay[]> {
  const rows = await fetchTreasuryCsvRows(year);
  if (rows.length > 0) return rows;
  throw new Error("Could not load US Treasury yield curve.");
}

export interface DebtSnapshot {
  date: string;
  totalDebtTrillions: number;
}

/** Fetches latest US public debt-to-the-penny from official US Treasury Fiscal Data API (keyless). */
export async function fetchUsDebt(): Promise<DebtSnapshot | null> {
  const res = await getPlatform().external(
    "fiscaldata",
    "/services/api/fiscal_service/v2/accounting/od/debt_to_penny?sort=-record_date&page%5Bsize%5D=1",
  );
  if (res.status < 200 || res.status >= 300) return null;
  const json = JSON.parse(res.body) as { data?: { record_date?: string; tot_pub_debt_out_amt?: string }[] };
  const row = json.data?.[0];
  const amt = Number(row?.tot_pub_debt_out_amt);
  if (!row?.record_date || !Number.isFinite(amt)) return null;
  return { date: row.record_date, totalDebtTrillions: amt / 1e12 };
}

export interface FredIndicator {
  id: string;
  label: string;
  value: number | null;
  prev: number | null;
  date: string | null;
  unit: string;
}

export const FRED_SERIES = [
  { id: "FEDFUNDS", label: "Fed Funds", unit: "%", yoy: false },
  { id: "UNRATE", label: "US Unemployment", unit: "%", yoy: false },
  { id: "CPIAUCSL", label: "US CPI YoY", unit: "%", yoy: true },
  { id: "BAMLH0A0HYM2", label: "US HY OAS", unit: "%", yoy: false },
  { id: "T10YIE", label: "10Y Breakeven", unit: "%", yoy: false },
] as const;

export function parseFredObservations(raw: unknown, yoy: boolean): { value: number | null; prev: number | null; date: string | null } {
  const obs = ((raw as { observations?: { date?: string; value?: string }[] } | null)?.observations ?? []).filter(
    (o) => o.value !== undefined && o.value !== "." && Number.isFinite(Number(o.value)),
  );
  if (obs.length === 0) return { value: null, prev: null, date: null };
  const latest = Number(obs[0]!.value);
  const date = obs[0]!.date ?? null;
  if (yoy) {
    const yearAgo = obs[12] ? Number(obs[12]!.value) : NaN;
    if (!Number.isFinite(yearAgo) || yearAgo <= 0) return { value: null, prev: null, date };
    return { value: ((latest - yearAgo) / yearAgo) * 100, prev: null, date };
  }
  const prev = obs[1] ? Number(obs[1]!.value) : null;
  return { value: latest, prev, date };
}

/** Loads optional FRED series when the user has a FRED key configured. */
export async function fetchFredIndicators(): Promise<{ configured: boolean; items: FredIndicator[] }> {
  const platform = getPlatform();
  const status = await platform.externalStatus().catch(() => ({ twelvedata: false, fred: false }));
  if (!status.fred) return { configured: false, items: [] };
  const items = await Promise.all(
    FRED_SERIES.map(async (s): Promise<FredIndicator> => {
      try {
        const res = await platform.external(
          "fred",
          `/fred/series/observations?series_id=${encodeURIComponent(s.id)}&sort_order=desc&limit=14&file_type=json`,
        );
        if (res.status < 200 || res.status >= 300) return { id: s.id, label: s.label, value: null, prev: null, date: null, unit: s.unit };
        const parsed = parseFredObservations(JSON.parse(res.body), s.yoy);
        return { id: s.id, label: s.label, ...parsed, unit: s.unit };
      } catch {
        return { id: s.id, label: s.label, value: null, prev: null, date: null, unit: s.unit };
      }
    }),
  );
  return { configured: true, items };
}
