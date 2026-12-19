/** Corporate actions, dividend schedule and NAV return helpers. Pure TypeScript, no React. */

export type CorporateActionType = "split" | "dividend" | "ticker_change";

/** Matches core/api/corp.ts CorporateActionDto. */
export interface CorporateActionDto {
  actionId: string;
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  currency: string;
  type: CorporateActionType;
  effectiveDate: string;
  ratioOrAmount: string;
  createdBy: string;
  createdAt: string;
  version: number;
}

/** Matches core/api/corp.ts NavEntryDto. */
export interface NavEntryDto {
  portfolioId: string;
  date: string;
  nav: string;
  cash: string;
}

export interface SplitPreview {
  newQuantity: number;
  newAvgCost: number;
  notionalDelta: number;
}

export interface DividendScheduleRow {
  actionId: string;
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  currency: string;
  effectiveDate: string;
  month: string;
  perShare: number;
  quantity: number;
  amountNative: number;
  fxRate: number | null;
  amountGbp: number | null;
}

export interface MonthlyDividendTotal {
  month: string;
  amountGbp: number;
}

export interface DividendSchedule {
  rows: DividendScheduleRow[];
  monthlyTotalsGbp: MonthlyDividendTotal[];
  totalAnnualGbp: number;
}

export interface NavReturnRow {
  date: string;
  nav: number;
  cash: number;
  cashPct: number;
  dayReturnPct: number | null;
  cumReturnPct: number | null;
}

export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const POSITIVE_DECIMAL_RE = /^(?:0\.\d*[1-9]\d*|[1-9]\d*(?:\.\d+)?)$/;
export const NON_NEGATIVE_DECIMAL_RE = /^(?:0(?:\.0+)?|0\.\d*[1-9]\d*|[1-9]\d*(?:\.\d+)?)$/;

/**
 * Preview a stock split or consolidation on a holding.
 * Returns unchanged values and 0 delta when the ratio is not a finite positive number.
 */
export function previewSplitImpact(quantity: number, avgCost: number, ratio: number): SplitPreview {
  if (!Number.isFinite(quantity) || !Number.isFinite(avgCost) || !Number.isFinite(ratio) || ratio <= 0) {
    return { newQuantity: quantity, newAvgCost: avgCost, notionalDelta: 0 };
  }
  const newQuantity = quantity * ratio;
  const newAvgCost = avgCost / ratio;
  const before = quantity * avgCost;
  const rawDelta = newQuantity * newAvgCost - before;
  const notionalDelta = Math.abs(rawDelta) < 1e-12 * Math.max(1, Math.abs(before)) ? 0 : rawDelta;
  return { newQuantity, newAvgCost, notionalDelta };
}

function resolveFxToGbp(currency: string, fxToGbp?: Record<string, number>): number | null {
  const ccy = currency.toUpperCase();
  if (ccy === "GBP") return 1;
  const supplied = fxToGbp?.[ccy] ?? fxToGbp?.[currency];
  if (supplied !== undefined && Number.isFinite(supplied) && supplied > 0) return supplied;
  if (ccy === "GBX") return 0.01;
  return null;
}

/**
 * Project dividend payouts for held positive positions from corporate action rows.
 * Converts each row to GBP using `fxToGbp` (GBP is always 1, GBX defaults to 0.01).
 * Unknown currencies stay unpriced (`fxRate: null`, `amountGbp: null`).
 */
export function projectDividendSchedule(
  actions: CorporateActionDto[],
  positionsBySecurityId: Record<string, { quantity: string }>,
  fxToGbp?: Record<string, number>,
): DividendSchedule {
  const rows: DividendScheduleRow[] = [];
  for (const a of actions) {
    if (a.type !== "dividend") continue;
    const pos = positionsBySecurityId[a.securityId];
    if (!pos) continue;
    const quantity = Number(pos.quantity);
    const perShare = Number(a.ratioOrAmount);
    if (!Number.isFinite(quantity) || quantity <= 0) continue;
    if (!Number.isFinite(perShare) || perShare <= 0) continue;
    const amountNative = perShare * quantity;
    const fxRate = resolveFxToGbp(a.currency, fxToGbp);
    const amountGbp = fxRate !== null ? amountNative * fxRate : null;
    rows.push({
      actionId: a.actionId,
      securityId: a.securityId,
      symbol: a.symbol,
      exchange: a.exchange,
      name: a.name,
      currency: a.currency,
      effectiveDate: a.effectiveDate,
      month: a.effectiveDate.slice(0, 7),
      perShare,
      quantity,
      amountNative,
      fxRate,
      amountGbp,
    });
  }

  rows.sort((x, y) => x.effectiveDate.localeCompare(y.effectiveDate) || x.symbol.localeCompare(y.symbol));

  const byMonth = new Map<string, number>();
  let totalAnnualGbp = 0;
  for (const row of rows) {
    if (row.amountGbp === null) continue;
    byMonth.set(row.month, (byMonth.get(row.month) ?? 0) + row.amountGbp);
    totalAnnualGbp += row.amountGbp;
  }

  const monthlyTotalsGbp: MonthlyDividendTotal[] = Array.from(byMonth.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, amountGbp]) => ({ month, amountGbp }));

  return { rows, monthlyTotalsGbp, totalAnnualGbp };
}

/**
 * Compute cash percentage, daily return percentage, and cumulative return percentage
 * for a newest-first list of NAV snapshots. Returns rows ordered newest-first.
 */
export function computeNavReturns(entriesNewestFirst: { date: string; nav: string; cash: string }[]): NavReturnRow[] {
  if (entriesNewestFirst.length === 0) return [];
  const asc = [...entriesNewestFirst].sort((a, b) => a.date.localeCompare(b.date));
  const startNav = Number(asc[0]?.nav ?? "0");
  const outAsc: NavReturnRow[] = [];

  for (let i = 0; i < asc.length; i++) {
    const entry = asc[i];
    if (!entry) continue;
    const nav = Number(entry.nav);
    const cash = Number(entry.cash);
    const prevNav = i > 0 ? Number(asc[i - 1]?.nav ?? "0") : 0;
    const cashPct = Number.isFinite(nav) && nav > 0 && Number.isFinite(cash) ? (cash / nav) * 100 : 0;
    const dayReturnPct =
      i > 0 && Number.isFinite(prevNav) && prevNav > 0 && Number.isFinite(nav)
        ? ((nav - prevNav) / prevNav) * 100
        : null;
    const cumReturnPct =
      Number.isFinite(startNav) && startNav > 0 && Number.isFinite(nav)
        ? ((nav - startNav) / startNav) * 100
        : null;

    outAsc.push({ date: entry.date, nav, cash, cashPct, dayReturnPct, cumReturnPct });
  }

  return outAsc.reverse();
}
