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

function buildRebasedChart(
  curve: readonly { date: string; nav: number; benchmark?: number | null }[],
  fundName: string,
  benchSym: string,
) {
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
 * Redesigned single-page A4 overall / monthly institutional fund tearsheet (`REPORT TEARSHEET`).
 */
export function buildOnePageTearsheetPdf(doc: Document, data: TearsheetData): Blob {
  const { canvas, ctx } = createA4Page(doc);
  const m = data.metrics;
  const ccy = data.baseCurrency;

  let y = drawHeader(
    ctx,
    `CLAUDIA SECURITIES  /  FUND TEARSHEET`,
    data.fundName || "Portfolio Tearsheet",
    `${data.strategy ? `${data.strategy}  ·  ` : ""}${data.periodStart ?? "—"} to ${data.periodEnd ?? "—"}  ·  Benchmark ${data.benchmarkSymbol}  ·  ${formatTimestamp(data.generatedAtIso)}`,
    `${data.period} REPORT`,
  );

  // Clean 2x3 executive metric strip
  const kpis: PdfKpiItem[] = [
    {
      label: `NAV (${ccy})`,
      value: formatMoneyShort(m.navGbp, ccy),
      sub: `Start Cap ${formatMoneyShort(m.startingCapitalGbp, ccy)}`,
      tone: "accent",
    },
    {
      label: `${data.period} Return`,
      value: optPct(m.periodReturnPct),
      sub: `${data.benchmarkSymbol} ${optPct(m.benchmarkReturnPct)} · Active ${optPct(m.activeReturnPct)}`,
      tone: toneOf(m.periodReturnPct),
    },
    {
      label: "Sharpe Ratio",
      value: optNum(m.sharpe),
      sub: `Ann. Alpha ${optPct(m.alphaAnnPct)}`,
      tone: toneOf(m.sharpe),
    },
    {
      label: "Ann. Volatility",
      value: optPct(m.annualisedVolPct, false),
      sub: `Max Drawdown ${optPct(m.maxDrawdownPct)}`,
    },
    {
      label: "10D VaR (95 / 99)",
      value: `${optPct(m.var10d95Pct, false)} / ${optPct(m.var10d99Pct, false)}`,
      sub: `Positive Months ${optPct(m.positiveMonthsPct, false)}`,
      tone: "down",
    },
    {
      label: "Gross / Net Exp",
      value: `${formatPct(m.grossExposurePct)} / ${formatPct(m.netExposurePct, { signed: true })}`,
      sub: `Cash Buffer ${formatPct(m.cashPct)}`,
    },
  ];
  y = drawKpiGrid(ctx, kpis, A4_MARGIN, y, A4_INNER_W, 3, 38) + 4;

  // NAV vs Benchmark chart
  y = drawSectionBand(ctx, `Performance vs ${data.benchmarkSymbol}`, y, "Rebased = 100");
  const { dates, series } = buildRebasedChart(data.curve, data.fundName, data.benchmarkSymbol);
  y = drawMiniLineChart(ctx, A4_MARGIN, y, A4_INNER_W, 134, dates, series, { baseLine: 100, unit: "Rebased = 100" }) + 6;

  // Monthly returns matrix
  if (data.monthlyReturns.length > 0 && data.period !== "1W") {
    y = drawSectionBand(ctx, "Monthly Returns (%)", y, "Compounded monthly NAV");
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
    y = drawTable(ctx, cols, rows, A4_MARGIN, y, { rowH: 13.5, headerH: 12.5, fontSize: 6.1 }) + 8;
  } else if (data.holdingMoves.length > 0) {
    y = drawSectionBand(ctx, `Holding Moves (${data.period})`, y, `${data.holdingMoves.length} holdings`);
    const cols = [
      { header: "Ticker", width: 64 },
      { header: "Side", width: 42 },
      { header: "Weight", width: 56, align: "right" as const },
      { header: "Move %", width: 60, align: "right" as const },
      { header: "Local P&L", width: 82, align: "right" as const },
      { header: "FX P&L", width: 78, align: "right" as const },
      { header: `Total (${ccy})`, width: 92, align: "right" as const },
      { header: "bps", width: A4_INNER_W - 474, align: "right" as const },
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
    y = drawTable(ctx, cols, rows, A4_MARGIN, y, { rowH: 13.5, headerH: 12.5, fontSize: 6.4 }) + 8;
  }

  // Two-column Top Longs & Top Shorts (clean 4-column layout)
  const colGap = 16;
  const halfW = (A4_INNER_W - colGap) / 2;
  const holdStartY = y;
  const longBandY = drawSectionBand(ctx, "Top Long Holdings", holdStartY, `${data.topLongs.length}`, A4_MARGIN, halfW);
  const shortBandY = drawSectionBand(ctx, "Top Short Holdings", holdStartY, `${data.topShorts.length}`, A4_MARGIN + halfW + colGap, halfW);
  const holdCols = [
    { header: "Ticker", width: 52 },
    { header: "Sector", width: halfW - 146 },
    { header: "Weight", width: 46, align: "right" as const },
    { header: "Unrl. %", width: 48, align: "right" as const },
  ];
  const mapHold = (h: TearsheetData["topLongs"][number]): PdfTableCell[] => [
    { text: h.symbol, bold: true },
    { text: h.sector, tone: "muted" },
    { text: formatPct(h.weightNavPct) },
    { text: optPct(h.unrealisedPnlPct), tone: toneOf(h.unrealisedPnlPct) },
  ];
  const yLong = data.topLongs.length > 0
    ? drawTable(ctx, holdCols, data.topLongs.slice(0, 6).map(mapHold), A4_MARGIN, longBandY, { rowH: 13.5, headerH: 12.5, fontSize: 6.5 })
    : (drawText(ctx, "No open long positions.", A4_MARGIN + 2, longBandY + 10, halfW - 4, { size: 7.2, color: pdfInk.textMuted }), longBandY + 22);
  const yShort = data.topShorts.length > 0
    ? drawTable(ctx, holdCols, data.topShorts.slice(0, 6).map(mapHold), A4_MARGIN + halfW + colGap, shortBandY, { rowH: 13.5, headerH: 12.5, fontSize: 6.5 })
    : (drawText(ctx, "No open short positions.", A4_MARGIN + halfW + colGap + 2, shortBandY + 10, halfW - 4, { size: 7.2, color: pdfInk.textMuted }), shortBandY + 22);
  y = Math.max(yLong, yShort) + 10;

  // Exposure & Factor Bars (3 columns)
  const thirdGap = 14;
  const thirdW = (A4_INNER_W - thirdGap * 2) / 3;
  const barY = y;
  const yS = drawHorizontalBars(
    ctx,
    "Sector Exposure (% NAV)",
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
          label: ib.etf,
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
  y = Math.max(yS, yC, yF) + 10;

  if (data.commentary && y < 735) {
    y = drawSectionBand(ctx, `PM Commentary  /  ${data.commentary.title}`, y, data.commentary.author);
    const maxLines = Math.max(2, Math.floor((798 - y) / 10.5));
    const lines = wrapTextLines(ctx, data.commentary.body, A4_INNER_W - 4, 7.5, maxLines);
    lines.forEach((line, idx) => {
      drawText(ctx, line, A4_MARGIN + 2, y + 8 + idx * 10.5, A4_INNER_W - 4, { size: 7.5, color: pdfInk.text });
    });
  }

  drawFooter(ctx, `CLAUDIA SECURITIES  ·  ${data.period} FUND TEARSHEET  ·  Amounts in ${ccy}. Internal investor reporting.`, 1, 1);
  return buildPdfFromCanvases([canvas]);
}

/**
 * Redesigned Weekly Investor Activity & Movements Report (`REPORT WEEKLY`).
 * Emphasises executed trades, weekly P&L/movers, overall fund curve context, exposures, and commentary.
 * Intentionally omits noisy 1-week Sharpe ratios.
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
      "CLAUDIA SECURITIES  /  WEEKLY INVESTOR REPORT",
      report.fundName || "Weekly Report",
      `${continuationTitle}  ·  ${report.fromDate} to ${report.toDate}`,
      "CONTINUED",
    );
  };

  let y = drawHeader(
    current.ctx,
    "CLAUDIA SECURITIES  /  WEEKLY INVESTOR REPORT",
    report.fundName || "Weekly Investor Report",
    `${report.strategy ? `${report.strategy}  ·  ` : ""}Activity & Movements  ·  ${report.fromDate} to ${report.toDate}  ·  ${formatTimestamp(report.generatedAtIso)}`,
    "WEEKLY BRIEF",
  );

  // Weekly-first 2x3 strip (no 1W Sharpe)
  const kpis: PdfKpiItem[] = [
    {
      label: `Ending NAV (${ccy})`,
      value: formatMoneyShort(report.navGbp, ccy),
      sub: `Overall Return ${optPct(report.overallReturnPct)}`,
      tone: "accent",
    },
    {
      label: "Weekly Return",
      value: optPct(report.weeklyReturnPct),
      sub: `${report.benchmarkSymbol} ${optPct(report.benchmarkReturnPct)} · Active ${optPct(report.activeReturnPct)}`,
      tone: toneOf(report.weeklyReturnPct),
    },
    {
      label: `Weekly P&L (${ccy})`,
      value: formatMoneyShort(report.pnl.totalPnlGbp, ccy),
      sub: `Local ${formatMoneyShort(report.pnl.localPnlGbp, ccy)} / FX ${formatMoneyShort(report.pnl.fxPnlGbp, ccy)}`,
      tone: toneOf(report.pnl.totalPnlGbp),
    },
    {
      label: "Trades Executed",
      value: String(report.activity.tradeCount),
      sub: `Turnover ${report.activity.turnoverPctNav.toFixed(1)}% · Fees ${formatMoneyShort(report.activity.totalFeesGbp, ccy)}`,
    },
    {
      label: "Gross / Net Exp",
      value: `${formatPct(report.grossExposurePct)} / ${formatPct(report.netExposurePct, { signed: true })}`,
      sub: `Cash Buffer ${formatPct(report.cashPct)}`,
    },
    {
      label: "Current Drawdown",
      value: optPct(report.currentDrawdownPct, false),
      sub: "From peak NAV",
      tone: "down",
    },
  ];
  y = drawKpiGrid(current.ctx, kpis, A4_MARGIN, y, A4_INNER_W, 3, 38) + 4;

  // Weekly P&L & Factor Driver Strip
  y = drawSectionBand(current.ctx, "Weekly P&L & Factor Drivers", y, `All values in ${ccy}`);
  const pnlKpis: PdfKpiItem[] = [
    { label: "Long P&L", value: formatMoneyShort(report.pnl.longPnlGbp, ccy), tone: toneOf(report.pnl.longPnlGbp) },
    { label: "Short P&L", value: formatMoneyShort(report.pnl.shortPnlGbp, ccy), tone: toneOf(report.pnl.shortPnlGbp) },
    { label: "Local Return", value: formatMoneyShort(report.pnl.localPnlGbp, ccy), tone: toneOf(report.pnl.localPnlGbp) },
    { label: "FX Translation", value: formatMoneyShort(report.pnl.fxPnlGbp, ccy), tone: toneOf(report.pnl.fxPnlGbp) },
    { label: "Market Factor", value: report.pnl.marketPnlGbp !== null ? formatMoneyShort(report.pnl.marketPnlGbp, ccy) : "—", tone: toneOf(report.pnl.marketPnlGbp) },
    { label: "Industry Factor", value: report.pnl.industryPnlGbp !== null ? formatMoneyShort(report.pnl.industryPnlGbp, ccy) : "—", tone: toneOf(report.pnl.industryPnlGbp) },
    { label: "Macro Factors", value: report.pnl.macroPnlGbp !== null ? formatMoneyShort(report.pnl.macroPnlGbp, ccy) : "—", tone: toneOf(report.pnl.macroPnlGbp) },
    { label: "Selection Alpha", value: report.pnl.alphaPnlGbp !== null ? formatMoneyShort(report.pnl.alphaPnlGbp, ccy) : "—", tone: toneOf(report.pnl.alphaPnlGbp) },
  ];
  y = drawKpiGrid(current.ctx, pnlKpis, A4_MARGIN, y, A4_INNER_W, 4, 29) + 4;

  // Trades Executed This Week (prominent on Page 1, auto-paginating)
  y = drawSectionBand(
    current.ctx,
    `Trades Executed This Week (${report.activity.tradeCount})`,
    y,
    `Notional ${formatMoneyShort(report.activity.totalNotionalGbp, ccy)}`,
  );
  const tradeCols = [
    { header: "Date", width: 52 },
    { header: "Side", width: 34 },
    { header: "Ticker", width: 46 },
    { header: "Qty", width: 42, align: "right" as const },
    { header: "Price", width: 66, align: "right" as const },
    { header: "FX", width: 36, align: "right" as const },
    { header: "Notional", width: 64, align: "right" as const },
    { header: "Fees", width: 44, align: "right" as const },
    { header: "Note / Rationale", width: A4_INNER_W - 384 },
  ];
  if (report.trades.length === 0) {
    drawText(current.ctx, "No booked trades executed during this reporting window.", A4_MARGIN + 2, y + 8, A4_INNER_W - 4, {
      size: 7.4,
      color: pdfInk.textMuted,
    });
    y += 22;
  } else {
    let idx = 0;
    while (idx < report.trades.length) {
      const avail = 795 - y - 16;
      if (avail < 28) {
        y = newPage("Trades Executed (cont.)");
        y = drawSectionBand(current.ctx, "Trades Executed (continued)", y);
      }
      const maxRows = Math.max(1, Math.floor((795 - y - 16) / 13.5));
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
      y = drawTable(current.ctx, tradeCols, rows, A4_MARGIN, y, { rowH: 13.5, headerH: 12.5, fontSize: 6.3 }) + 8;
      idx += slice.length;
    }
  }

  // Weekly Movers
  if (report.movers.length > 0) {
    if (y > 620) y = newPage("Weekly Movers & Overall Context");
    y = drawSectionBand(current.ctx, "Weekly Movers (Contributors & Detractors)", y, `${report.movers.length} holdings`);
    const mvCols = [
      { header: "Ticker", width: 56 },
      { header: "Side", width: 38 },
      { header: "Weight", width: 48, align: "right" as const },
      { header: "Move %", width: 54, align: "right" as const },
      { header: "Local P&L", width: 78, align: "right" as const },
      { header: "FX P&L", width: 72, align: "right" as const },
      { header: `Total (${ccy})`, width: 88, align: "right" as const },
      { header: "bps", width: A4_INNER_W - 434, align: "right" as const },
    ];
    const mvRows = report.movers.slice(0, 10).map((m): PdfTableCell[] => [
      { text: m.symbol, bold: true },
      { text: m.side },
      { text: formatPct(m.weightNavPct) },
      { text: optPct(m.periodMovePct), tone: toneOf(m.periodMovePct) },
      { text: formatMoneyShort(m.localPnlGbp, ccy), tone: toneOf(m.localPnlGbp) },
      { text: formatMoneyShort(m.fxPnlGbp, ccy), tone: toneOf(m.fxPnlGbp) },
      { text: formatMoneyShort(m.periodPnlGbp, ccy), bold: true, tone: toneOf(m.periodPnlGbp) },
      { text: m.contribBps !== null ? `${m.contribBps >= 0 ? "+" : ""}${m.contribBps.toFixed(1)}` : "—", tone: toneOf(m.contribBps) },
    ]);
    y = drawTable(current.ctx, mvCols, mvRows, A4_MARGIN, y, { rowH: 13.5, headerH: 12.5, fontSize: 6.4 }) + 8;
  }

  // Overall Fund Performance Context (since inception chart) & Current Exposures
  const histCurve = report.historicalCurve.length >= 2 ? report.historicalCurve : report.curve;
  if (histCurve.length >= 2) {
    if (y > 620) y = newPage("Overall Performance & Exposures");
    y = drawSectionBand(
      current.ctx,
      `Overall Fund Performance vs ${report.benchmarkSymbol}`,
      y,
      `Inception ${optPct(report.overallReturnPct)} · Rebased = 100`,
    );
    const { dates, series } = buildRebasedChart(histCurve, report.fundName, report.benchmarkSymbol);
    y = drawMiniLineChart(current.ctx, A4_MARGIN, y, A4_INNER_W, 114, dates, series, { baseLine: 100, unit: "Rebased = 100" }) + 8;
  }

  if (y > 660) y = newPage("Exposures & Commentary");
  const thirdGap = 14;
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
  y = Math.max(y1, y2, y3) + 10;

  if (report.commentaryText) {
    if (y > 720) y = newPage("PM Weekly Commentary");
    y = drawSectionBand(current.ctx, "PM Weekly Commentary & Outlook", y);
    const lines = wrapTextLines(current.ctx, report.commentaryText, A4_INNER_W - 4, 7.8, 80);
    for (const line of lines) {
      if (y > 796) {
        y = newPage("PM Weekly Commentary (cont.)");
        y = drawSectionBand(current.ctx, "PM Weekly Commentary (continued)", y);
      }
      drawText(current.ctx, line, A4_MARGIN + 2, y + 8, A4_INNER_W - 4, { size: 7.8, color: pdfInk.text });
      y += 11;
    }
  }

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
