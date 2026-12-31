import { formatMoneyShort, formatPct, formatTimestamp } from "@shared/format";
import {
  A4_INNER_W,
  A4_MARGIN,
  buildPdfFromCanvases,
  createA4Page,
  drawFooter,
  drawHeader,
  drawHorizontalBars,
  drawKpiGrid,
  drawMiniLineChart,
  drawSectionBand,
  drawTable,
  drawText,
  pdfInk,
  wrapTextLines,
  type PdfKpiItem,
  type PdfLineSeries,
  type PdfTableCell,
} from "@shared/pdf/canvasPdf";
import type { TearsheetData, WeeklyInvestorReportData } from "./types";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function optPct(v: number | null | undefined, signed = true): string {
  return v !== null && v !== undefined && Number.isFinite(v) ? formatPct(v, { signed }) : "—";
}

function optNum(v: number | null | undefined, digits = 2): string {
  return v !== null && v !== undefined && Number.isFinite(v) ? v.toFixed(digits) : "—";
}

function toneOf(v: number | null | undefined): "up" | "down" | undefined {
  if (v === null || v === undefined || !Number.isFinite(v) || Math.abs(v) < 1e-9) return undefined;
  return v > 0 ? "up" : "down";
}

function buildRebasedChart(curve: readonly { date: string; nav: number; benchmark?: number | null }[], fundName: string, benchSym: string) {
  const dates = curve.map((p) => p.date);
  const series: PdfLineSeries[] = [];
  if (curve.length >= 2 && curve[0]!.nav > 0) {
    const base = curve[0]!.nav;
    series.push({
      label: fundName,
      color: pdfInk.accent,
      values: curve.map((p) => (p.nav / base) * 100),
    });
  }
  const firstBench = curve.find((p) => p.benchmark !== null && p.benchmark !== undefined && p.benchmark > 0)?.benchmark ?? null;
  if (firstBench !== null && firstBench > 0) {
    series.push({
      label: benchSym,
      color: pdfInk.textMuted,
      dashed: true,
      values: curve.map((p) => (p.benchmark && p.benchmark > 0 ? (p.benchmark / firstBench) * 100 : null)),
    });
  }
  return { dates, series };
}

/**
 * Exports a dense, institutional single-page A4 PDF tearsheet from live TearsheetData.
 */
export function buildOnePageTearsheetPdf(doc: Document, data: TearsheetData): Blob {
  const { canvas, ctx } = createA4Page(doc);
  const m = data.metrics;
  const ccy = data.baseCurrency;

  let y = drawHeader(
    ctx,
    `CLAUDIA SECURITIES    /    ${data.period} FUND TEARSHEET`,
    data.fundName || "Portfolio Tearsheet",
    `${data.strategy ? `${data.strategy}  ·  ` : ""}Window: ${data.periodStart ?? "—"} to ${data.periodEnd ?? "—"}  ·  Bench: ${data.benchmarkSymbol}  ·  ${formatTimestamp(data.generatedAtIso)}`,
  );

  const kpis: PdfKpiItem[] = [
    { label: `NAV (${ccy})`, value: formatMoneyShort(m.navGbp, ccy), tone: "accent" },
    { label: `${data.period} Return`, value: optPct(m.periodReturnPct), tone: toneOf(m.periodReturnPct) },
    { label: `Bench (${data.benchmarkSymbol})`, value: optPct(m.benchmarkReturnPct) },
    { label: "Active Return", value: optPct(m.activeReturnPct), tone: toneOf(m.activeReturnPct) },
    { label: "Gross / Net", value: `${formatPct(m.grossExposurePct)} / ${formatPct(m.netExposurePct, { signed: true })}` },
    { label: "Ann. Vol", value: optPct(m.annualisedVolPct, false) },
    { label: "Current Sharpe", value: optNum(m.sharpe), tone: toneOf(m.sharpe) },
    { label: "Alpha (Ann.)", value: optPct(m.alphaAnnPct), tone: toneOf(m.alphaAnnPct) },
    { label: "Max Drawdown", value: optPct(m.maxDrawdownPct), tone: "down" },
    { label: "10D VaR (95 / 99)", value: `${optPct(m.var10d95Pct, false)} / ${optPct(m.var10d99Pct, false)}`, tone: "down" },
  ];
  y = drawKpiGrid(ctx, kpis, A4_MARGIN, y, A4_INNER_W, 5, 28) + 4;

  // NAV vs Benchmark chart
  y = drawSectionBand(ctx, `NAV vs ${data.benchmarkSymbol} (Rebased = 100)`, y);
  const { dates, series } = buildRebasedChart(data.curve, data.fundName, data.benchmarkSymbol);
  y = drawMiniLineChart(ctx, A4_MARGIN, y, A4_INNER_W, 118, dates, series, { baseLine: 100, unit: "Rebased = 100" }) + 5;

  // Monthly returns matrix OR holding moves when period === "1W"
  if (data.monthlyReturns.length > 0 && data.period !== "1W") {
    y = drawSectionBand(ctx, "Monthly Returns (%)", y);
    const colW = (A4_INNER_W - 36 - 42) / 12;
    const cols = [
      { header: "Year", width: 36 },
      ...MONTHS.map((label) => ({ header: label, width: colW, align: "right" as const })),
      { header: "YTD", width: 42, align: "right" as const },
    ];
    const rows = data.monthlyReturns.slice(0, 4).map((yr) => [
      { text: String(yr.year), bold: true } as PdfTableCell,
      ...yr.months.map((v) => ({ text: v === null ? "—" : optPct(v), tone: toneOf(v) ?? "muted" }) as PdfTableCell),
      { text: optPct(yr.ytdPct), bold: true, tone: toneOf(yr.ytdPct) ?? "muted" } as PdfTableCell,
    ]);
    y = drawTable(ctx, cols, rows, A4_MARGIN, y, { rowH: 12, headerH: 11.5, fontSize: 5.8 }) + 5;
  } else if (data.holdingMoves.length > 0) {
    y = drawSectionBand(ctx, `Top Holding Moves (${data.period})`, y, `${data.holdingMoves.length} holdings`);
    const cols = [
      { header: "Ticker", width: 62 },
      { header: "Side", width: 38 },
      { header: "Weight", width: 52, align: "right" as const },
      { header: "Move %", width: 58, align: "right" as const },
      { header: `Local P&L`, width: 82, align: "right" as const },
      { header: `FX P&L`, width: 78, align: "right" as const },
      { header: `Total P&L (${ccy})`, width: 96, align: "right" as const },
      { header: "bps", width: A4_INNER_W - 466, align: "right" as const },
    ];
    const rows = data.holdingMoves.slice(0, 6).map((r) => [
      { text: r.symbol, bold: true },
      r.side,
      formatPct(r.weightNavPct),
      { text: optPct(r.periodMovePct), tone: toneOf(r.periodMovePct) },
      { text: formatMoneyShort(r.localPnlGbp, ccy), tone: toneOf(r.localPnlGbp) },
      { text: formatMoneyShort(r.fxPnlGbp, ccy), tone: toneOf(r.fxPnlGbp) },
      { text: formatMoneyShort(r.periodPnlGbp, ccy), bold: true, tone: toneOf(r.periodPnlGbp) },
      { text: r.contribBps !== null ? `${r.contribBps >= 0 ? "+" : ""}${r.contribBps.toFixed(1)}` : "—", tone: toneOf(r.contribBps) },
    ]);
    y = drawTable(ctx, cols, rows, A4_MARGIN, y, { rowH: 11.5, headerH: 11, fontSize: 6.2 }) + 5;
  }

  // Two-column Top Longs & Top Shorts
  const colGap = 12;
  const halfW = (A4_INNER_W - colGap) / 2;
  const holdStartY = y;
  const longBandY = drawSectionBand(ctx, "Top Long Holdings", holdStartY, `${data.topLongs.length}`, A4_MARGIN, halfW);
  const shortBandY = drawSectionBand(ctx, "Top Short Holdings", holdStartY, `${data.topShorts.length}`, A4_MARGIN + halfW + colGap, halfW);
  const holdCols = [
    { header: "Ticker", width: 52 },
    { header: "Sector", width: 72 },
    { header: `MV (${ccy})`, width: 62, align: "right" as const },
    { header: "Wt%", width: 38, align: "right" as const },
    { header: "Unrl%", width: halfW - 224, align: "right" as const },
  ];
  const mapHold = (h: TearsheetData["topLongs"][number]): PdfTableCell[] => [
    { text: h.symbol, bold: true },
    { text: h.sector, tone: "muted" },
    { text: formatMoneyShort(h.marketValueGbp, ccy) },
    { text: formatPct(h.weightNavPct) },
    { text: optPct(h.unrealisedPnlPct), tone: toneOf(h.unrealisedPnlPct) },
  ];
  const yLong = data.topLongs.length > 0
    ? drawTable(ctx, holdCols, data.topLongs.slice(0, 7).map(mapHold), A4_MARGIN, longBandY, { rowH: 11.5, headerH: 11, fontSize: 6 })
    : (drawText(ctx, "No open long positions.", A4_MARGIN + 4, longBandY + 11, halfW - 8, { size: 7, color: pdfInk.textMuted }), longBandY + 20);
  const yShort = data.topShorts.length > 0
    ? drawTable(ctx, holdCols, data.topShorts.slice(0, 7).map(mapHold), A4_MARGIN + halfW + colGap, shortBandY, { rowH: 11.5, headerH: 11, fontSize: 6 })
    : (drawText(ctx, "No open short positions.", A4_MARGIN + halfW + colGap + 4, shortBandY + 11, halfW - 8, { size: 7, color: pdfInk.textMuted }), shortBandY + 20);
  y = Math.max(yLong, yShort) + 6;

  // Exposure & Factor Bars (3 columns)
  const thirdGap = 10;
  const thirdW = (A4_INNER_W - thirdGap * 2) / 3;
  const barY = y;
  const yS = drawHorizontalBars(
    ctx,
    "Sector Exposure (Gross % NAV)",
    data.sectorExposure.slice(0, 6).map((s) => ({
      label: s.label,
      value: s.weightNavPct,
      valueText: formatPct(s.weightNavPct),
      tone: "accent",
    })),
    A4_MARGIN,
    barY,
    thirdW,
  );
  const yC = drawHorizontalBars(
    ctx,
    "Currency Exposure (% NAV)",
    data.currencyExposure.slice(0, 6).map((c) => ({
      label: c.label,
      value: c.weightNavPct,
      valueText: formatPct(c.weightNavPct),
    })),
    A4_MARGIN + thirdW + thirdGap,
    barY,
    thirdW,
  );
  const factorBars = data.factors
    ? [
        { label: `Market (${data.factors.marketProxy})`, value: data.factors.marketBeta, valueText: `${data.factors.marketBeta.toFixed(2)}x` },
        ...data.factors.industryBetas.slice(0, 3).map((ib) => ({
          label: `${ib.etf}`,
          value: ib.beta,
          valueText: `${ib.beta.toFixed(2)}x`,
        })),
        ...(data.factors.ratesBeta !== null
          ? [{ label: "Rates (TLT)", value: data.factors.ratesBeta, valueText: `${data.factors.ratesBeta.toFixed(2)}x` }]
          : []),
        { label: `R² ${formatPct(data.factors.r2 * 100)}`, value: data.factors.systematicPct / 100, valueText: `Sys ${formatPct(data.factors.systematicPct)}`, tone: "muted" as const },
      ]
    : [];
  const yF = drawHorizontalBars(ctx, "Multi-Factor Exposures", factorBars, A4_MARGIN + (thirdW + thirdGap) * 2, barY, thirdW);
  y = Math.max(yS, yC, yF) + 6;

  // Optional PM commentary excerpt (fits remaining space on page 1)
  if (data.commentary && y < 745) {
    y = drawSectionBand(ctx, `PM Commentary — ${data.commentary.title}`, y, data.commentary.author);
    const maxLines = Math.max(2, Math.floor((798 - y) / 9.5));
    const lines = wrapTextLines(ctx, data.commentary.body, A4_INNER_W - 8, 7.2, maxLines);
    lines.forEach((line, idx) => {
      drawText(ctx, line, A4_MARGIN + 4, y + 8 + idx * 9.5, A4_INNER_W - 8, { size: 7.2, color: pdfInk.text });
    });
  }

  drawFooter(ctx, `CLAUDIA SECURITIES  ·  ${data.period} TEARSHEET  ·  Amounts in ${ccy}. Internal investor reporting.`, 1, 1);
  return buildPdfFromCanvases([canvas]);
}

/**
 * Exports the complete Weekly Investor Report (KPIs, factor P&L, trades executed, movers,
 * holdings/exposure snapshot, and PM commentary) into ONE downloadable A4 PDF file.
 * Automatically paginates cleanly when trade count or commentary exceeds a single page.
 */
export function buildWeeklyInvestorPdf(doc: Document, report: WeeklyInvestorReportData): Blob {
  const ccy = report.baseCurrency;
  const pages: HTMLCanvasElement[] = [];
  let current = createA4Page(doc);
  pages.push(current.canvas);

  const newPage = (continuationTitle: string): number => {
    current = createA4Page(doc);
    pages.push(current.canvas);
    return drawHeader(
      current.ctx,
      `CLAUDIA SECURITIES    /    WEEKLY INVESTOR REPORT (CONTINUED)`,
      report.fundName || "Weekly Report",
      `${continuationTitle}  ·  ${report.fromDate} to ${report.toDate}`,
    );
  };

  let y = drawHeader(
    current.ctx,
    "CLAUDIA SECURITIES    /    WEEKLY INVESTOR REPORT",
    report.fundName || "Weekly Investor Report",
    `${report.strategy ? `${report.strategy}  ·  ` : ""}Period: ${report.fromDate} to ${report.toDate}  ·  Bench: ${report.benchmarkSymbol}  ·  ${formatTimestamp(report.generatedAtIso)}`,
  );

  // Executive KPI Strip
  const kpis: PdfKpiItem[] = [
    { label: `Ending NAV (${ccy})`, value: formatMoneyShort(report.navGbp, ccy), tone: "accent" },
    { label: "Weekly Return", value: optPct(report.weeklyReturnPct), tone: toneOf(report.weeklyReturnPct) },
    { label: `Weekly P&L (${ccy})`, value: formatMoneyShort(report.pnl.totalPnlGbp, ccy), tone: toneOf(report.pnl.totalPnlGbp) },
    { label: `Bench (${report.benchmarkSymbol})`, value: optPct(report.benchmarkReturnPct) },
    { label: "Active Return", value: optPct(report.activeReturnPct), tone: toneOf(report.activeReturnPct) },
    { label: "Current Sharpe", value: optNum(report.currentSharpe), tone: toneOf(report.currentSharpe) },
    { label: "Current Alpha (Ann.)", value: optPct(report.currentAlphaAnnPct), tone: toneOf(report.currentAlphaAnnPct) },
    { label: "Current Drawdown", value: optPct(report.currentDrawdownPct, false), tone: "down" },
    { label: "Gross / Net", value: `${formatPct(report.grossExposurePct)} / ${formatPct(report.netExposurePct, { signed: true })}` },
    { label: "Cash Buffer", value: formatPct(report.cashPct) },
  ];
  y = drawKpiGrid(current.ctx, kpis, A4_MARGIN, y, A4_INNER_W, 5, 28) + 4;

  // Weekly P&L & Factor Driver Breakdown
  y = drawSectionBand(current.ctx, "Weekly P&L & Factor Attribution", y, `All values in ${ccy}`);
  const pnlKpis: PdfKpiItem[] = [
    { label: "Local Return P&L", value: formatMoneyShort(report.pnl.localPnlGbp, ccy), tone: toneOf(report.pnl.localPnlGbp) },
    { label: "FX Translation", value: formatMoneyShort(report.pnl.fxPnlGbp, ccy), tone: toneOf(report.pnl.fxPnlGbp) },
    { label: "Long P&L", value: formatMoneyShort(report.pnl.longPnlGbp, ccy), tone: toneOf(report.pnl.longPnlGbp) },
    { label: "Short P&L", value: formatMoneyShort(report.pnl.shortPnlGbp, ccy), tone: toneOf(report.pnl.shortPnlGbp) },
    { label: "Market Factor P&L", value: report.pnl.marketPnlGbp !== null ? formatMoneyShort(report.pnl.marketPnlGbp, ccy) : "—", tone: toneOf(report.pnl.marketPnlGbp) },
    { label: "Industry Factor P&L", value: report.pnl.industryPnlGbp !== null ? formatMoneyShort(report.pnl.industryPnlGbp, ccy) : "—", tone: toneOf(report.pnl.industryPnlGbp) },
    { label: "Macro Factor P&L", value: report.pnl.macroPnlGbp !== null ? formatMoneyShort(report.pnl.macroPnlGbp, ccy) : "—", tone: toneOf(report.pnl.macroPnlGbp) },
    { label: "Selection Alpha P&L", value: report.pnl.alphaPnlGbp !== null ? formatMoneyShort(report.pnl.alphaPnlGbp, ccy) : "—", tone: toneOf(report.pnl.alphaPnlGbp) },
  ];
  y = drawKpiGrid(current.ctx, pnlKpis, A4_MARGIN, y, A4_INNER_W, 4, 25) + 4;

  // NAV vs Benchmark chart
  if (report.curve.length >= 2) {
    y = drawSectionBand(current.ctx, `NAV vs ${report.benchmarkSymbol} (Rebased = 100)`, y);
    const { dates, series } = buildRebasedChart(report.curve, report.fundName, report.benchmarkSymbol);
    y = drawMiniLineChart(current.ctx, A4_MARGIN, y, A4_INNER_W, 102, dates, series, { baseLine: 100, unit: "Rebased = 100" }) + 5;
  }

  // Trades Executed This Period (paginates cleanly!)
  y = drawSectionBand(
    current.ctx,
    `Trades Executed (${report.activity.tradeCount})`,
    y,
    `Turnover ${report.activity.turnoverPctNav.toFixed(1)}% · Fees ${formatMoneyShort(report.activity.totalFeesGbp, ccy)}`,
  );
  const tradeCols = [
    { header: "Date", width: 52 },
    { header: "Side", width: 34 },
    { header: "Ticker", width: 46 },
    { header: "Qty", width: 42, align: "right" as const },
    { header: "Price", width: 66, align: "right" as const },
    { header: "FX", width: 36, align: "right" as const },
    { header: `Notional`, width: 64, align: "right" as const },
    { header: "Fees", width: 44, align: "right" as const },
    { header: "Note / Rationale", width: A4_INNER_W - 384 },
  ];
  if (report.trades.length === 0) {
    drawText(current.ctx, "No trades executed during this reporting window.", A4_MARGIN + 4, y + 10, A4_INNER_W - 8, {
      size: 7.2,
      color: pdfInk.textMuted,
    });
    y += 19;
  } else {
    let idx = 0;
    while (idx < report.trades.length) {
      const avail = 795 - y - 14;
      if (avail < 26) {
        y = newPage("Trades Executed (cont.)");
        y = drawSectionBand(current.ctx, "Trades Executed (continued)", y);
      }
      const maxRows = Math.max(1, Math.floor((795 - y - 14) / 11.5));
      const slice = report.trades.slice(idx, idx + maxRows);
      const rows = slice.map((t): PdfTableCell[] => [
        { text: t.tradeDate },
        { text: t.side, bold: true, tone: t.side === "SHORT" || t.side === "SELL" ? "down" : "up" },
        { text: t.symbol, bold: true },
        { text: t.quantity.toLocaleString("en-GB", { maximumFractionDigits: 4 }) },
        { text: `${t.priceLocal.toFixed(2)} ${t.currency}` },
        { text: t.fxToGbp.toFixed(3) },
        { text: formatMoneyShort(t.notionalGbp, ccy) },
        { text: formatMoneyShort(t.feesGbp, ccy), tone: "muted" },
        { text: t.note ?? "—", tone: "muted" },
      ]);
      y = drawTable(current.ctx, tradeCols, rows, A4_MARGIN, y, { rowH: 11.5, headerH: 11, fontSize: 6 }) + 5;
      idx += slice.length;
    }
  }

  // Top Weekly Movers
  if (report.movers.length > 0) {
    if (y > 660) y = newPage("Movers, Holdings & Commentary");
    y = drawSectionBand(current.ctx, "Top Weekly Movers (Contributors & Detractors)", y, `${report.movers.length} holdings`);
    const mvCols = [
      { header: "Ticker", width: 56 },
      { header: "Side", width: 38 },
      { header: "Weight", width: 48, align: "right" as const },
      { header: "Move %", width: 54, align: "right" as const },
      { header: `Local P&L`, width: 80, align: "right" as const },
      { header: `FX P&L`, width: 76, align: "right" as const },
      { header: `Total P&L (${ccy})`, width: 92, align: "right" as const },
      { header: "bps", width: A4_INNER_W - 444, align: "right" as const },
    ];
    const mvRows = report.movers.slice(0, 12).map((m): PdfTableCell[] => [
      { text: m.symbol, bold: true },
      { text: m.side },
      { text: formatPct(m.weightNavPct) },
      { text: optPct(m.periodMovePct), tone: toneOf(m.periodMovePct) },
      { text: formatMoneyShort(m.localPnlGbp, ccy), tone: toneOf(m.localPnlGbp) },
      { text: formatMoneyShort(m.fxPnlGbp, ccy), tone: toneOf(m.fxPnlGbp) },
      { text: formatMoneyShort(m.periodPnlGbp, ccy), bold: true, tone: toneOf(m.periodPnlGbp) },
      { text: m.contribBps !== null ? `${m.contribBps >= 0 ? "+" : ""}${m.contribBps.toFixed(1)}` : "—", tone: toneOf(m.contribBps) },
    ]);
    y = drawTable(current.ctx, mvCols, mvRows, A4_MARGIN, y, { rowH: 11.5, headerH: 11, fontSize: 6.1 }) + 5;
  }

  // Portfolio Snapshot & Factor Exposure
  if (y > 670) y = newPage("Portfolio Snapshot & Commentary");
  const thirdGap = 10;
  const thirdW = (A4_INNER_W - thirdGap * 2) / 3;
  const barY = y;
  const y1 = drawHorizontalBars(
    current.ctx,
    "Top Positions (% NAV)",
    [...report.topLongs.slice(0, 4), ...report.topShorts.slice(0, 3)].slice(0, 6).map((h) => ({
      label: h.symbol,
      value: h.weightNavPct,
      valueText: formatPct(h.weightNavPct),
    })),
    A4_MARGIN,
    barY,
    thirdW,
  );
  const y2 = drawHorizontalBars(
    current.ctx,
    "Sector Exposure (% NAV)",
    report.sectorExposure.slice(0, 6).map((s) => ({
      label: s.label,
      value: s.weightNavPct,
      valueText: formatPct(s.weightNavPct),
      tone: "accent",
    })),
    A4_MARGIN + thirdW + thirdGap,
    barY,
    thirdW,
  );
  const fBars = report.factors
    ? [
        { label: `Market (${report.factors.marketProxy})`, value: report.factors.marketBeta, valueText: `${report.factors.marketBeta.toFixed(2)}x` },
        ...report.factors.industryBetas.slice(0, 3).map((ib) => ({ label: ib.etf, value: ib.beta, valueText: `${ib.beta.toFixed(2)}x` })),
        ...(report.factors.ratesBeta !== null ? [{ label: "Rates (TLT)", value: report.factors.ratesBeta, valueText: `${report.factors.ratesBeta.toFixed(2)}x` }] : []),
        { label: `R² ${formatPct(report.factors.r2 * 100)}`, value: report.factors.systematicPct / 100, valueText: `Sys ${formatPct(report.factors.systematicPct)}`, tone: "muted" as const },
      ]
    : [];
  const y3 = drawHorizontalBars(current.ctx, "Current Factor Exposures", fBars, A4_MARGIN + (thirdW + thirdGap) * 2, barY, thirdW);
  y = Math.max(y1, y2, y3) + 6;

  // PM Weekly Commentary (paginates if long)
  if (report.commentaryText) {
    if (y > 720) y = newPage("PM Weekly Commentary");
    y = drawSectionBand(current.ctx, "PM Weekly Commentary & Outlook", y);
    const lines = wrapTextLines(current.ctx, report.commentaryText, A4_INNER_W - 8, 7.6, 80);
    for (const line of lines) {
      if (y > 798) {
        y = newPage("PM Weekly Commentary (cont.)");
        y = drawSectionBand(current.ctx, "PM Weekly Commentary (continued)", y);
      }
      drawText(current.ctx, line, A4_MARGIN + 4, y + 8, A4_INNER_W - 8, { size: 7.6, color: pdfInk.text });
      y += 10.5;
    }
  }

  // Stamp footers on all pages
  const total = pages.length;
  pages.forEach((pCanvas, i) => {
    const pCtx = pCanvas.getContext("2d");
    if (pCtx) {
      drawFooter(
        pCtx,
        `CLAUDIA SECURITIES  ·  WEEKLY INVESTOR REPORT (${report.fromDate} to ${report.toDate})  ·  Amounts in ${ccy}.`,
        i + 1,
        total,
      );
    }
  });

  return buildPdfFromCanvases(pages);
}
