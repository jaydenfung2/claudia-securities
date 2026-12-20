import { formatPct, formatTimestamp } from "@shared/format";
import type { PortfolioValuation, ValuatedPosition } from "@shared/portfolio/valuation";
import { themes } from "@shared/theme/themes";
import {
  REPORT_PERIODS,
  type CommentaryNote,
  type CurvePoint,
  type ExposureBucket,
  type HoldingSummary,
  type MonthlyReturnYear,
  type ReportPeriod,
  type TearsheetData,
  type TearsheetMetrics,
} from "./types";

const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export function parseReportPeriod(raw: string | undefined): ReportPeriod {
  const upper = (raw ?? "YTD").trim().toUpperCase();
  if (REPORT_PERIODS.includes(upper as ReportPeriod)) return upper as ReportPeriod;
  return "YTD";
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeMdCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/[\r\n]+/g, " ");
}

function periodStartDate(period: ReportPeriod, anchorDate: string): string | null {
  if (period === "ALL") return null;
  const year = anchorDate.slice(0, 4);
  const month = Number(anchorDate.slice(5, 7));
  if (!/^\d{4}$/.test(year) || !Number.isFinite(month) || month < 1 || month > 12) return null;
  if (period === "MTD") {
    return `${year}-${String(month).padStart(2, "0")}-01`;
  }
  if (period === "QTD") {
    const qStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
    return `${year}-${String(qStartMonth).padStart(2, "0")}-01`;
  }
  return `${year}-01-01`;
}

/**
 * Slices a daily curve to the requested reporting period, keeping the last observation
 * prior to the period start as the base point when available so period returns reflect
 * true start-to-end performance.
 */
export function sliceCurveByPeriod(
  rawCurve: readonly CurvePoint[],
  period: ReportPeriod,
  asOfDate?: string,
): CurvePoint[] {
  const sorted = [...rawCurve].sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) return [];
  if (period === "ALL") return sorted;

  const anchor = asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ? asOfDate : sorted[sorted.length - 1]!.date;
  const cutoff = periodStartDate(period, anchor);
  if (!cutoff) return sorted;

  let prior: CurvePoint | null = null;
  const inside: CurvePoint[] = [];
  for (const pt of sorted) {
    if (pt.date < cutoff) {
      prior = pt;
    } else if (pt.date <= anchor) {
      inside.push(pt);
    }
  }
  if (inside.length === 0) return prior ? [prior] : sorted.slice(-1);
  return prior ? [prior, ...inside] : inside;
}

/**
 * Computes a year × month compounding return matrix (%) from a daily NAV curve.
 * Each month compounds against the prior month's ending NAV (or the first available
 * NAV in the very first month of the series).
 */
export function buildMonthlyReturnMatrix(rawCurve: readonly CurvePoint[]): MonthlyReturnYear[] {
  const sorted = [...rawCurve]
    .filter((p) => Number.isFinite(p.nav) && p.nav > 0 && /^\d{4}-\d{2}-\d{2}$/.test(p.date))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length === 0) return [];

  // Record last NAV of each YYYY-MM and the first NAV of the entire series.
  const monthEnds = new Map<string, number>();
  for (const pt of sorted) {
    monthEnds.set(pt.date.slice(0, 7), pt.nav);
  }

  const orderedMonths = [...monthEnds.keys()].sort();
  const byYear = new Map<number, (number | null)[]>();

  let prevEndNav: number | null = null;
  for (let i = 0; i < orderedMonths.length; i++) {
    const ym = orderedMonths[i]!;
    const endNav = monthEnds.get(ym)!;
    const year = Number(ym.slice(0, 4));
    const monthIdx = Number(ym.slice(5, 7)) - 1;
    if (!byYear.has(year)) byYear.set(year, Array<number | null>(12).fill(null));

    const startNav = prevEndNav ?? sorted.find((p) => p.date.slice(0, 7) === ym)?.nav ?? endNav;
    const retPct = startNav > 0 ? ((endNav - startNav) / startNav) * 100 : null;
    if (monthIdx >= 0 && monthIdx < 12) {
      byYear.get(year)![monthIdx] = retPct;
    }
    prevEndNav = endNav;
  }

  return [...byYear.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([year, months]) => {
      let factor = 1;
      let count = 0;
      for (const m of months) {
        if (m !== null && Number.isFinite(m)) {
          factor *= 1 + m / 100;
          count += 1;
        }
      }
      return {
        year,
        months,
        ytdPct: count > 0 ? (factor - 1) * 100 : null,
      };
    });
}

export function computeCurveRiskStats(curve: readonly CurvePoint[]): {
  periodReturnPct: number | null;
  benchmarkReturnPct: number | null;
  activeReturnPct: number | null;
  annualisedVolPct: number | null;
  sharpe: number | null;
  maxDrawdownPct: number | null;
} {
  const valid = curve.filter((p) => Number.isFinite(p.nav) && p.nav > 0);
  if (valid.length < 2) {
    return {
      periodReturnPct: null,
      benchmarkReturnPct: null,
      activeReturnPct: null,
      annualisedVolPct: null,
      sharpe: null,
      maxDrawdownPct: null,
    };
  }

  const first = valid[0]!;
  const last = valid[valid.length - 1]!;
  const periodReturnPct = ((last.nav - first.nav) / first.nav) * 100;

  const benchPoints = valid.filter((p) => p.benchmark !== null && p.benchmark !== undefined && Number.isFinite(p.benchmark) && p.benchmark > 0);
  const benchmarkReturnPct =
    benchPoints.length >= 2
      ? (((benchPoints[benchPoints.length - 1]!.benchmark ?? 0) - (benchPoints[0]!.benchmark ?? 1)) /
          (benchPoints[0]!.benchmark ?? 1)) *
        100
      : null;

  const activeReturnPct = benchmarkReturnPct !== null ? periodReturnPct - benchmarkReturnPct : null;

  const dailyReturns: number[] = [];
  let peak = valid[0]!.nav;
  let maxDd = 0;
  for (let i = 1; i < valid.length; i++) {
    const prev = valid[i - 1]!.nav;
    const cur = valid[i]!.nav;
    if (prev > 0) dailyReturns.push((cur - prev) / prev);
    if (cur > peak) peak = cur;
    if (peak > 0) {
      const dd = ((cur - peak) / peak) * 100;
      if (dd < maxDd) maxDd = dd;
    }
  }

  let annualisedVolPct: number | null = null;
  let sharpe: number | null = null;
  if (dailyReturns.length >= 2) {
    const mean = dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length;
    const variance =
      dailyReturns.reduce((acc, r) => acc + (r - mean) * (r - mean), 0) / (dailyReturns.length - 1);
    const std = Math.sqrt(Math.max(0, variance));
    annualisedVolPct = std * Math.sqrt(252) * 100;
    sharpe = std > 1e-12 ? (mean / std) * Math.sqrt(252) : null;
  }

  return {
    periodReturnPct,
    benchmarkReturnPct,
    activeReturnPct,
    annualisedVolPct,
    sharpe,
    maxDrawdownPct: maxDd,
  };
}

export function buildTearsheetData(params: {
  fundName: string;
  strategy: string | null;
  baseCurrency: string;
  benchmarkSymbol: string;
  period: ReportPeriod;
  valuation: PortfolioValuation;
  rawCurve: readonly CurvePoint[];
  sectorBySymbol?: Record<string, string | undefined>;
  commentary?: CommentaryNote | null;
  generatedAtIso?: string;
  topN?: number;
}): TearsheetData {
  const { valuation, period } = params;
  const topN = params.topN ?? 10;
  const slicedCurve = sliceCurveByPeriod(params.rawCurve, period);
  const curveStats = computeCurveRiskStats(slicedCurve);
  const monthlyReturns = buildMonthlyReturnMatrix(params.rawCurve);

  let posMonths = 0;
  let totalMonths = 0;
  for (const yr of monthlyReturns) {
    for (const m of yr.months) {
      if (m !== null && Number.isFinite(m)) {
        totalMonths += 1;
        if (m > 0) posMonths += 1;
      }
    }
  }

  const nav = valuation.totalNavGbp;
  const pctOfNav = (v: number) => (Math.abs(nav) > 1e-9 ? (v / nav) * 100 : 0);

  const toHolding = (p: ValuatedPosition): HoldingSummary => ({
    symbol: p.symbol,
    name: p.name,
    currency: p.currency,
    sector: params.sectorBySymbol?.[p.symbol.toUpperCase()]?.trim() || "Unclassified",
    side: p.side === "SHORT" ? "SHORT" : "LONG",
    quantity: p.quantity,
    marketValueGbp: p.marketValueGbp,
    weightNavPct: p.weightNavPct,
    unrealisedPnlPct: p.unrealisedPnlPct,
  });

  const equities = valuation.openPositions.filter((p) => !p.isCash && p.side !== "FLAT");
  const topLongs = equities
    .filter((p) => p.side === "LONG")
    .sort((a, b) => b.marketValueGbp - a.marketValueGbp)
    .slice(0, topN)
    .map(toHolding);
  const topShorts = equities
    .filter((p) => p.side === "SHORT")
    .sort((a, b) => Math.abs(b.marketValueGbp) - Math.abs(a.marketValueGbp))
    .slice(0, topN)
    .map(toHolding);

  const sectorMap = new Map<string, number>();
  for (const p of equities) {
    const sector = params.sectorBySymbol?.[p.symbol.toUpperCase()]?.trim() || "Unclassified";
    sectorMap.set(sector, (sectorMap.get(sector) ?? 0) + Math.abs(p.marketValueGbp));
  }
  const sectorExposure: ExposureBucket[] = [...sectorMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([label, valueGbp]) => ({ label, valueGbp, weightNavPct: pctOfNav(valueGbp) }));

  const currencyExposure: ExposureBucket[] = valuation.currencyBreakdown.map((c) => ({
    label: c.currency,
    valueGbp: c.valueGbp,
    weightNavPct: c.weightNavPct,
  }));

  const cashGbp = valuation.freeCashGbp + valuation.foreignCashGbp;
  const metrics: TearsheetMetrics = {
    navGbp: valuation.totalNavGbp,
    startingCapitalGbp: valuation.startingCapitalGbp,
    periodReturnPct: curveStats.periodReturnPct,
    benchmarkReturnPct: curveStats.benchmarkReturnPct,
    activeReturnPct: curveStats.activeReturnPct,
    annualisedVolPct: curveStats.annualisedVolPct,
    sharpe: curveStats.sharpe,
    maxDrawdownPct: curveStats.maxDrawdownPct,
    positiveMonthsPct: totalMonths > 0 ? (posMonths / totalMonths) * 100 : null,
    longExposureGbp: valuation.longMarketValueGbp,
    longExposurePct: pctOfNav(valuation.longMarketValueGbp),
    shortExposureGbp: valuation.shortMarketValueGbp,
    shortExposurePct: pctOfNav(valuation.shortMarketValueGbp),
    grossExposureGbp: valuation.grossExposureGbp,
    grossExposurePct: valuation.grossExposurePct,
    netExposureGbp: valuation.netExposureGbp,
    netExposurePct: valuation.netExposurePct,
    cashGbp,
    cashPct: pctOfNav(cashGbp),
  };

  return {
    fundName: params.fundName,
    strategy: params.strategy,
    baseCurrency: params.baseCurrency,
    benchmarkSymbol: params.benchmarkSymbol,
    period,
    periodStart: slicedCurve[0]?.date ?? null,
    periodEnd: slicedCurve[slicedCurve.length - 1]?.date ?? null,
    generatedAtIso: params.generatedAtIso ?? new Date().toISOString(),
    metrics,
    curve: slicedCurve,
    monthlyReturns,
    topLongs,
    topShorts,
    currencyExposure,
    sectorExposure,
    commentary: params.commentary ?? null,
  };
}

function fmtOptPct(v: number | null, signed = true): string {
  return v !== null && Number.isFinite(v) ? formatPct(v, { signed }) : "—";
}

function fmtOptNum(v: number | null, decimals = 2): string {
  return v !== null && Number.isFinite(v) ? v.toFixed(decimals) : "—";
}

function fmtMoneyVal(v: number, ccy: string): string {
  return `${new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v)} ${ccy}`;
}

export function buildMarkdownTearsheet(data: TearsheetData): string {
  const m = data.metrics;
  const ccy = data.baseCurrency;
  const lines: string[] = [];

  lines.push(`# ${data.fundName} — Tearsheet (${data.period})`);
  if (data.strategy) lines.push(`> ${data.strategy}`);
  lines.push("");
  lines.push(
    `**Window:** ${data.periodStart ?? "—"} to ${data.periodEnd ?? "—"} · **Benchmark:** ${data.benchmarkSymbol} · **Generated:** ${formatTimestamp(data.generatedAtIso)}`,
  );
  lines.push("");

  lines.push("## Summary Metrics");
  lines.push("| Metric | Value |");
  lines.push("| --- | ---: |");
  lines.push(`| NAV | ${fmtMoneyVal(m.navGbp, ccy)} |`);
  lines.push(`| Period Return | ${fmtOptPct(m.periodReturnPct)} |`);
  lines.push(`| Benchmark (${escapeMdCell(data.benchmarkSymbol)}) | ${fmtOptPct(m.benchmarkReturnPct)} |`);
  lines.push(`| Active Return | ${fmtOptPct(m.activeReturnPct)} |`);
  lines.push(`| Annualised Vol | ${fmtOptPct(m.annualisedVolPct, false)} |`);
  lines.push(`| Sharpe | ${fmtOptNum(m.sharpe)} |`);
  lines.push(`| Max Drawdown | ${fmtOptPct(m.maxDrawdownPct)} |`);
  lines.push(`| Gross Exposure | ${fmtOptPct(m.grossExposurePct, false)} (${fmtMoneyVal(m.grossExposureGbp, ccy)}) |`);
  lines.push(`| Net Exposure | ${fmtOptPct(m.netExposurePct, true)} (${fmtMoneyVal(m.netExposureGbp, ccy)}) |`);
  lines.push(`| Cash | ${fmtOptPct(m.cashPct, false)} (${fmtMoneyVal(m.cashGbp, ccy)}) |`);
  lines.push("");

  if (data.monthlyReturns.length > 0) {
    lines.push("## Monthly Returns (%)");
    lines.push(`| Year | ${MONTH_LABELS.join(" | ")} | YTD |`);
    lines.push(`| --- | ${MONTH_LABELS.map(() => "---:").join(" | ")} | ---: |`);
    for (const row of data.monthlyReturns) {
      const cells = row.months.map((v) => (v !== null ? fmtOptPct(v) : "—"));
      lines.push(`| ${row.year} | ${cells.join(" | ")} | ${fmtOptPct(row.ytdPct)} |`);
    }
    lines.push("");
  }

  lines.push("## Top Long Holdings");
  if (data.topLongs.length === 0) {
    lines.push("_No open long positions._");
  } else {
    lines.push(`| Symbol | Name | Sector | MV (${ccy}) | Weight | Unreal. % |`);
    lines.push("| --- | --- | --- | ---: | ---: | ---: |");
    for (const h of data.topLongs) {
      lines.push(
        `| ${escapeMdCell(h.symbol)} | ${escapeMdCell(h.name)} | ${escapeMdCell(h.sector)} | ${fmtMoneyVal(h.marketValueGbp, ccy)} | ${fmtOptPct(h.weightNavPct, false)} | ${fmtOptPct(h.unrealisedPnlPct)} |`,
      );
    }
  }
  lines.push("");

  lines.push("## Top Short Holdings");
  if (data.topShorts.length === 0) {
    lines.push("_No open short positions._");
  } else {
    lines.push(`| Symbol | Name | Sector | MV (${ccy}) | Weight | Unreal. % |`);
    lines.push("| --- | --- | --- | ---: | ---: | ---: |");
    for (const h of data.topShorts) {
      lines.push(
        `| ${escapeMdCell(h.symbol)} | ${escapeMdCell(h.name)} | ${escapeMdCell(h.sector)} | ${fmtMoneyVal(h.marketValueGbp, ccy)} | ${fmtOptPct(h.weightNavPct, false)} | ${fmtOptPct(h.unrealisedPnlPct)} |`,
      );
    }
  }
  lines.push("");

  lines.push("## Currency Exposure");
  if (data.currencyExposure.length === 0) {
    lines.push("_No currency breakdown available._");
  } else {
    lines.push(`| Currency | MV (${ccy}) | Weight |`);
    lines.push("| --- | ---: | ---: |");
    for (const c of data.currencyExposure) {
      lines.push(`| ${escapeMdCell(c.label)} | ${fmtMoneyVal(c.valueGbp, ccy)} | ${fmtOptPct(c.weightNavPct, false)} |`);
    }
  }
  lines.push("");

  if (data.sectorExposure.length > 0) {
    lines.push("## Sector Exposure (Gross)");
    lines.push(`| Sector | Gross MV (${ccy}) | % NAV |`);
    lines.push("| --- | ---: | ---: |");
    for (const s of data.sectorExposure) {
      lines.push(`| ${escapeMdCell(s.label)} | ${fmtMoneyVal(s.valueGbp, ccy)} | ${fmtOptPct(s.weightNavPct, false)} |`);
    }
    lines.push("");
  }

  if (data.commentary) {
    lines.push(`## PM Commentary — ${data.commentary.title}`);
    lines.push(`_${data.commentary.author} · ${formatTimestamp(data.commentary.updatedAt)}_`);
    lines.push("");
    lines.push(data.commentary.body);
    lines.push("");
  }

  return lines.join("\n");
}

function renderHtmlHoldingsTable(rows: readonly HoldingSummary[], ccy: string): string {
  if (rows.length === 0) return `<p class="muted">No open positions.</p>`;
  const body = rows
    .map(
      (h) => `<tr>
        <td><strong>${escapeHtml(h.symbol)}</strong></td>
        <td>${escapeHtml(h.name)}</td>
        <td>${escapeHtml(h.sector)}</td>
        <td class="num">${escapeHtml(fmtMoneyVal(h.marketValueGbp, ccy))}</td>
        <td class="num">${escapeHtml(fmtOptPct(h.weightNavPct, false))}</td>
        <td class="num ${h.unrealisedPnlPct >= 0 ? "up" : "down"}">${escapeHtml(fmtOptPct(h.unrealisedPnlPct))}</td>
      </tr>`,
    )
    .join("\n");
  return `<table>
    <thead><tr><th>Symbol</th><th>Name</th><th>Sector</th><th class="num">MV (${escapeHtml(ccy)})</th><th class="num">Weight</th><th class="num">Unreal. %</th></tr></thead>
    <tbody>${body}</tbody>
  </table>`;
}

/**
 * Generates a standalone printable HTML tearsheet using shared light theme tokens.
 * All dynamic strings are strictly HTML-escaped so the output is safe against XSS.
 */
export function buildHtmlTearsheet(data: TearsheetData): string {
  const t = themes.light;
  const m = data.metrics;
  const ccy = data.baseCurrency;

  const monthlySection =
    data.monthlyReturns.length === 0
      ? `<p class="muted">Insufficient history for monthly matrix.</p>`
      : `<table>
          <thead><tr><th>Year</th>${MONTH_LABELS.map((lbl) => `<th class="num">${lbl}</th>`).join("")}<th class="num">YTD</th></tr></thead>
          <tbody>
            ${data.monthlyReturns
              .map(
                (yr) => `<tr>
                  <td><strong>${yr.year}</strong></td>
                  ${yr.months
                    .map((v) =>
                      v === null
                        ? `<td class="num muted">—</td>`
                        : `<td class="num ${v >= 0 ? "up" : "down"}">${escapeHtml(fmtOptPct(v))}</td>`,
                    )
                    .join("")}
                  <td class="num ${yr.ytdPct === null ? "muted" : yr.ytdPct >= 0 ? "up" : "down"}"><strong>${escapeHtml(fmtOptPct(yr.ytdPct))}</strong></td>
                </tr>`,
              )
              .join("\n")}
          </tbody>
        </table>`;

  const ccySection =
    data.currencyExposure.length === 0
      ? `<p class="muted">No currency exposure data.</p>`
      : `<table>
          <thead><tr><th>Currency</th><th class="num">Value (${escapeHtml(ccy)})</th><th class="num">% NAV</th></tr></thead>
          <tbody>
            ${data.currencyExposure
              .map(
                (c) => `<tr><td>${escapeHtml(c.label)}</td><td class="num">${escapeHtml(fmtMoneyVal(c.valueGbp, ccy))}</td><td class="num">${escapeHtml(fmtOptPct(c.weightNavPct, false))}</td></tr>`,
              )
              .join("\n")}
          </tbody>
        </table>`;

  const sectorSection =
    data.sectorExposure.length === 0
      ? `<p class="muted">No sector exposure data.</p>`
      : `<table>
          <thead><tr><th>Sector</th><th class="num">Gross MV (${escapeHtml(ccy)})</th><th class="num">% NAV</th></tr></thead>
          <tbody>
            ${data.sectorExposure
              .map(
                (s) => `<tr><td>${escapeHtml(s.label)}</td><td class="num">${escapeHtml(fmtMoneyVal(s.valueGbp, ccy))}</td><td class="num">${escapeHtml(fmtOptPct(s.weightNavPct, false))}</td></tr>`,
              )
              .join("\n")}
          </tbody>
        </table>`;

  const commentarySection = data.commentary
    ? `<section>
        <h2>PM Commentary — ${escapeHtml(data.commentary.title)}</h2>
        <p class="meta">${escapeHtml(data.commentary.author)} · ${escapeHtml(formatTimestamp(data.commentary.updatedAt))}</p>
        <div class="commentary">${escapeHtml(data.commentary.body).replaceAll("\n", "<br>")}</div>
      </section>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(data.fundName)} — ${escapeHtml(data.period)} Tearsheet</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px 28px;
      font-family: Arial, sans-serif;
      font-size: 12px;
      line-height: 1.45;
      color: ${t.text};
      background: ${t.bg};
    }
    header {
      border-bottom: 2px solid ${t.accent};
      padding-bottom: 10px;
      margin-bottom: 16px;
    }
    h1 { margin: 0 0 4px; font-size: 20px; }
    h2 {
      margin: 18px 0 6px;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: ${t.accent};
      border-bottom: 1px solid ${t.border};
      padding-bottom: 3px;
    }
    .meta { color: ${t.textMuted}; font-size: 11px; margin: 2px 0 0; }
    .kpis {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
      margin: 12px 0;
    }
    .kpi {
      border: 1px solid ${t.border};
      background: ${t.surface};
      padding: 8px 10px;
    }
    .kpi-label {
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: ${t.textMuted};
    }
    .kpi-value {
      font-size: 15px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      margin-top: 2px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 4px;
      font-variant-numeric: tabular-nums;
    }
    th, td {
      border: 1px solid ${t.border};
      padding: 4px 6px;
      text-align: left;
    }
    th {
      background: ${t.surface};
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: ${t.textMuted};
    }
    .num { text-align: right; }
    .up { color: ${t.up}; }
    .down { color: ${t.down}; }
    .muted { color: ${t.textMuted}; }
    .grid-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 14px;
    }
    .commentary {
      border: 1px solid ${t.border};
      background: ${t.surface};
      padding: 10px 12px;
      white-space: pre-wrap;
    }
    footer {
      margin-top: 20px;
      padding-top: 8px;
      border-top: 1px solid ${t.border};
      font-size: 10px;
      color: ${t.textMuted};
    }
    @media print {
      body { padding: 12px; }
      section { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <header>
    <h1>${escapeHtml(data.fundName)} — ${escapeHtml(data.period)} Tearsheet</h1>
    ${data.strategy ? `<p>${escapeHtml(data.strategy)}</p>` : ""}
    <p class="meta">Window: ${escapeHtml(data.periodStart ?? "—")} to ${escapeHtml(data.periodEnd ?? "—")} · Benchmark: ${escapeHtml(data.benchmarkSymbol)} · Generated: ${escapeHtml(formatTimestamp(data.generatedAtIso))}</p>
  </header>

  <section class="kpis">
    <div class="kpi"><div class="kpi-label">NAV</div><div class="kpi-value">${escapeHtml(fmtMoneyVal(m.navGbp, ccy))}</div></div>
    <div class="kpi"><div class="kpi-label">Period Return</div><div class="kpi-value ${m.periodReturnPct === null ? "" : m.periodReturnPct >= 0 ? "up" : "down"}">${escapeHtml(fmtOptPct(m.periodReturnPct))}</div></div>
    <div class="kpi"><div class="kpi-label">Benchmark (${escapeHtml(data.benchmarkSymbol)})</div><div class="kpi-value">${escapeHtml(fmtOptPct(m.benchmarkReturnPct))}</div></div>
    <div class="kpi"><div class="kpi-label">Active Return</div><div class="kpi-value ${m.activeReturnPct === null ? "" : m.activeReturnPct >= 0 ? "up" : "down"}">${escapeHtml(fmtOptPct(m.activeReturnPct))}</div></div>
    <div class="kpi"><div class="kpi-label">Annualised Vol</div><div class="kpi-value">${escapeHtml(fmtOptPct(m.annualisedVolPct, false))}</div></div>
    <div class="kpi"><div class="kpi-label">Sharpe</div><div class="kpi-value">${escapeHtml(fmtOptNum(m.sharpe))}</div></div>
    <div class="kpi"><div class="kpi-label">Max Drawdown</div><div class="kpi-value down">${escapeHtml(fmtOptPct(m.maxDrawdownPct))}</div></div>
    <div class="kpi"><div class="kpi-label">Gross / Net</div><div class="kpi-value">${escapeHtml(fmtOptPct(m.grossExposurePct, false))} / ${escapeHtml(fmtOptPct(m.netExposurePct, true))}</div></div>
  </section>

  <section>
    <h2>Monthly Returns (%)</h2>
    ${monthlySection}
  </section>

  <div class="grid-2">
    <section>
      <h2>Top Long Holdings</h2>
      ${renderHtmlHoldingsTable(data.topLongs, ccy)}
    </section>
    <section>
      <h2>Top Short Holdings</h2>
      ${renderHtmlHoldingsTable(data.topShorts, ccy)}
    </section>
  </div>

  <div class="grid-2">
    <section>
      <h2>Currency Exposure</h2>
      ${ccySection}
    </section>
    <section>
      <h2>Sector Exposure (Gross)</h2>
      ${sectorSection}
    </section>
  </div>

  ${commentarySection}

  <footer>
    Internal research tearsheet generated by Claudia Securities Terminal. Amounts are reported in ${escapeHtml(ccy)}.
  </footer>
</body>
</html>`;
}
