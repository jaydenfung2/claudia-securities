import type { MeetingItem } from "../meet/types";
import {
  A4_INNER_W,
  A4_MARGIN,
  buildPdfFromCanvases,
  createA4Page,
  drawFooter,
  drawHeader,
  drawHorizontalBars,
  drawKpiGrid,
  drawSectionBand,
  drawTable,
  drawText,
  pdfInk,
  type PdfKpiItem,
  type PdfTableCell,
} from "@shared/pdf/canvasPdf";
import { limitValues, type Bar, type RiskRow } from "./report";

interface Packet {
  fund: string;
  prepared: string;
  stats: [string, string][];
  exposure: Bar[];
  holdings: Bar[];
  factorBars?: Bar[];
  rows: RiskRow[];
  items: MeetingItem[];
  warning: string;
}

export function committeePdf(doc: Document, packet: Packet): Blob {
  const { canvas, ctx } = createA4Page(doc);

  let y = drawHeader(
    ctx,
    "CLAUDIA SECURITIES    /    INVESTMENT COMMITTEE",
    packet.fund || "Portfolio review",
    packet.prepared,
  );

  const kpis: PdfKpiItem[] = packet.stats.map(([label, value]) => ({
    label,
    value,
    tone: /breach|exception/i.test(label) && Number(value) > 0 ? "down" : undefined,
  }));
  y = drawKpiGrid(ctx, kpis, A4_MARGIN, y, A4_INNER_W, 4, 27) + 4;

  if (packet.warning) {
    drawText(ctx, packet.warning, A4_MARGIN, y + 10, A4_INNER_W, {
      size: 8.5,
      bold: true,
      color: pdfInk.textMuted,
    });
    y += 22;
  } else {
    const gap = 10;
    const cols = packet.factorBars && packet.factorBars.length > 0 ? 3 : 2;
    const colW = (A4_INNER_W - gap * (cols - 1)) / cols;
    const y1 = drawHorizontalBars(
      ctx,
      "Exposure / % NAV",
      packet.exposure.map((b) => ({ label: b.name, value: b.value, valueText: `${b.value.toFixed(1)}%` })),
      A4_MARGIN,
      y,
      colW,
      13,
    );
    const y2 = drawHorizontalBars(
      ctx,
      "Largest positions / % NAV",
      packet.holdings.map((b) => ({ label: b.name, value: b.value, valueText: `${b.value.toFixed(1)}%` })),
      A4_MARGIN + colW + gap,
      y,
      colW,
      13,
    );
    const y3 =
      cols === 3
        ? drawHorizontalBars(
            ctx,
            "Current factor betas",
            (packet.factorBars ?? []).slice(0, 6).map((b) => ({ label: b.name, value: b.value, valueText: `${b.value.toFixed(2)}x` })),
            A4_MARGIN + (colW + gap) * 2,
            y,
            colW,
            13,
          )
        : 0;
    y = Math.max(y1, y2, y3) + 6;
  }

  const order = ["Breach", "Warning", "Unavailable", "Within limit"];
  const rows = [...packet.rows].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
  const visibleLimits = rows.slice(0, 12);
  y = drawSectionBand(
    ctx,
    `Active risk limits (${rows.length})`,
    y,
    rows.length > visibleLimits.length ? `+${rows.length - visibleLimits.length} more in IC` : undefined,
  );
  if (rows.length === 0) {
    drawText(ctx, "No active limits configured.", A4_MARGIN + 4, y + 10, A4_INNER_W - 8, {
      size: 7.5,
      color: pdfInk.textMuted,
    });
    y += 18;
  } else {
    const lCols = [
      { header: "Limit", width: 162 },
      { header: "Category", width: 92 },
      { header: "Actual", width: 68, align: "right" as const },
      { header: "Rule", width: 78, align: "right" as const },
      { header: "Status", width: A4_INNER_W - 400, align: "right" as const },
    ];
    const lRows = visibleLimits.map((row): PdfTableCell[] => {
      const v = limitValues(row);
      return [
        { text: row.name || row.metricName, bold: true },
        { text: row.category, tone: "muted" },
        { text: v.actual },
        { text: v.threshold },
        {
          text: row.status,
          bold: true,
          tone: row.status === "Breach" ? "down" : row.status === "Warning" ? "accent" : row.status === "Within limit" ? "up" : "muted",
        },
      ];
    });
    y = drawTable(ctx, lCols, lRows, A4_MARGIN, y, { rowH: 13, headerH: 12, fontSize: 6.8 }) + 6;
  }

  const remainingH = 795 - y - 18;
  const capacity = Math.max(0, Math.floor(remainingH / 34));
  y = drawSectionBand(
    ctx,
    `Open PM escalations (${packet.items.length})`,
    y,
    packet.items.length > capacity ? `+${packet.items.length - capacity} more in IC` : undefined,
  );
  if (packet.items.length === 0) {
    drawText(ctx, "No open escalations.", A4_MARGIN + 4, y + 10, A4_INNER_W - 8, {
      size: 7.5,
      color: pdfInk.textMuted,
    });
  } else {
    packet.items.slice(0, capacity).forEach((item, idx) => {
      const ry = y + 11 + idx * 34;
      drawText(ctx, `${item.date}  /  ${item.symbol || "Fund"}  /  ${item.title}`, A4_MARGIN + 4, ry, A4_INNER_W - 8, {
        size: 7.6,
        bold: true,
      });
      drawText(ctx, `${item.decidedBy ?? "PM"}  /  ${item.decision}`, A4_MARGIN + 4, ry + 11, A4_INNER_W - 8, {
        size: 7,
        color: pdfInk.textMuted,
      });
    });
  }

  drawFooter(ctx, "COMMITTEE SUMMARY  ·  See IC for full limit controls, performance attribution, and escalation notes.", 1, 1);
  return buildPdfFromCanvases([canvas]);
}
