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
import { partitionRiskLimits } from "../risk/types";
import { limitValues, type Bar, type RiskRow } from "./report";

interface Packet {
  fund: string;
  prepared: string;
  stats: [string, string][];
  exposure: Bar[];
  holdings: Bar[];
  factorBars?: Bar[];
  rows: RiskRow[];
  actualRows?: RiskRow[];
  testingRows?: RiskRow[];
  items: MeetingItem[];
  warning: string;
}

function renderLimitBand(
  ctx: CanvasRenderingContext2D,
  title: string,
  subtitle: string,
  inputRows: RiskRow[],
  startY: number,
  maxRows: number,
): number {
  const order = ["Breach", "Warning", "Unavailable", "Within limit"];
  const rows = [...inputRows].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
  const visible = rows.slice(0, maxRows);
  let y = drawSectionBand(
    ctx,
    title,
    startY,
    rows.length > visible.length ? `+${rows.length - visible.length} more in IC` : subtitle,
  );
  if (rows.length === 0) {
    drawText(ctx, "No active limits configured.", A4_MARGIN + 2, y + 8, A4_INNER_W - 4, {
      size: 7.2,
      color: pdfInk.textMuted,
    });
    return y + 18;
  }
  const cols = [
    { header: "Limit", width: 170 },
    { header: "Category", width: 92 },
    { header: "Current", width: 68, align: "right" as const },
    { header: "Rule", width: 78, align: "right" as const },
    { header: "Status", width: A4_INNER_W - 408, align: "right" as const },
  ];
  const tableRows = visible.map((row): PdfTableCell[] => {
    const v = limitValues(row);
    return [
      { text: row.name || row.metricName, bold: true },
      { text: row.category, tone: "muted" },
      { text: v.actual },
      { text: v.threshold },
      {
        text: row.status,
        bold: true,
        tone:
          row.status === "Breach"
            ? "down"
            : row.status === "Warning"
              ? "accent"
              : row.status === "Within limit"
                ? "up"
                : "muted",
      },
    ];
  });
  y = drawTable(ctx, cols, tableRows, A4_MARGIN, y, { rowH: 13.5, headerH: 12.5, fontSize: 6.7 }) + 8;
  return y;
}

export function committeePdf(doc: Document, packet: Packet): Blob {
  const { canvas, ctx } = createA4Page(doc);

  let y = drawHeader(
    ctx,
    "CLAUDIA SECURITIES  /  INVESTMENT COMMITTEE",
    packet.fund || "Portfolio review",
    packet.prepared,
  );

  const kpis: PdfKpiItem[] = packet.stats.map(([label, value]) => ({
    label,
    value,
    tone: /breach|alert/i.test(label) && Number(value) > 0 ? "down" : undefined,
  }));
  y = drawKpiGrid(ctx, kpis, A4_MARGIN, y, A4_INNER_W, 4, 28) + 8;

  if (packet.warning) {
    drawText(ctx, packet.warning, A4_MARGIN, y + 10, A4_INNER_W, {
      size: 8.5,
      bold: true,
      color: pdfInk.textMuted,
    });
    y += 22;
  } else {
    const gap = 14;
    const cols = packet.factorBars && packet.factorBars.length > 0 ? 3 : 2;
    const colW = (A4_INNER_W - gap * (cols - 1)) / cols;
    const y1 = drawHorizontalBars(
      ctx,
      "Exposure (% NAV)",
      packet.exposure.map((b) => ({ label: b.name, value: b.value, valueText: `${b.value.toFixed(1)}%` })),
      A4_MARGIN,
      y,
      colW,
      14,
    );
    const y2 = drawHorizontalBars(
      ctx,
      "Largest Positions (% NAV)",
      packet.holdings.map((b) => ({ label: b.name, value: b.value, valueText: `${b.value.toFixed(1)}%` })),
      A4_MARGIN + colW + gap,
      y,
      colW,
      14,
    );
    const y3 =
      cols === 3
        ? drawHorizontalBars(
            ctx,
            "Current Factor Betas",
            (packet.factorBars ?? []).slice(0, 6).map((b) => ({ label: b.name, value: b.value, valueText: `${b.value.toFixed(2)}x` })),
            A4_MARGIN + (colW + gap) * 2,
            y,
            colW,
            14,
          )
        : 0;
    y = Math.max(y1, y2, y3) + 10;
  }

  const partitioned =
    packet.actualRows && packet.testingRows
      ? { actual: packet.actualRows, testing: packet.testingRows }
      : partitionRiskLimits(packet.rows);

  y = renderLimitBand(
    ctx,
    `Actual Mandate Limits (${partitioned.actual.length})`,
    "Realised NAV & structure",
    partitioned.actual,
    y,
    8,
  );
  y = renderLimitBand(
    ctx,
    `Historical & Model Testing Limits (${partitioned.testing.length})`,
    "Backcast & ADV tests",
    partitioned.testing,
    y,
    6,
  );

  const remainingH = 795 - y - 18;
  const capacity = Math.max(0, Math.floor(remainingH / 32));
  y = drawSectionBand(
    ctx,
    `Open PM Escalations (${packet.items.length})`,
    y,
    packet.items.length > capacity ? `+${packet.items.length - capacity} more in IC` : undefined,
  );
  if (packet.items.length === 0) {
    drawText(ctx, "No open escalations.", A4_MARGIN + 2, y + 8, A4_INNER_W - 4, {
      size: 7.5,
      color: pdfInk.textMuted,
    });
  } else {
    packet.items.slice(0, capacity).forEach((item, idx) => {
      const ry = y + 10 + idx * 32;
      drawText(ctx, `${item.date}  /  ${item.symbol || "Fund"}  /  ${item.title}`, A4_MARGIN + 2, ry, A4_INNER_W - 4, {
        size: 7.5,
        bold: true,
      });
      drawText(ctx, `${item.decidedBy ?? "PM"}  /  ${item.decision}`, A4_MARGIN + 2, ry + 11, A4_INNER_W - 4, {
        size: 6.9,
        color: pdfInk.textMuted,
      });
    });
  }

  drawFooter(ctx, "COMMITTEE SUMMARY  ·  Actual mandate limits separated from historical backcast & liquidity tests.", 1, 1);
  return buildPdfFromCanvases([canvas]);
}
