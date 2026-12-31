import { themes } from "@shared/theme/themes";

export const A4_WIDTH = 595;
export const A4_HEIGHT = 842;
export const A4_SCALE = 3;
export const A4_MARGIN = 34;
export const A4_INNER_W = A4_WIDTH - A4_MARGIN * 2;

export const pdfInk = themes.light;

const PDF_FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

export interface PdfJpegPage {
  jpeg: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

/**
 * Pure PDF-1.4 writer embedding one or more JPEG canvases as full A4 pages.
 * Zero external dependencies; browser text shaping preserves all Unicode characters.
 */
export function buildPdfFromJpegs(pages: readonly PdfJpegPage[]): Blob {
  if (pages.length === 0) throw new Error("Cannot create a PDF with zero pages.");

  const parts: BlobPart[] = [];
  const offsets: number[] = [0];
  let size = 0;

  function add(value: string | Uint8Array<ArrayBuffer>) {
    const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
    parts.push(bytes);
    size += bytes.length;
  }

  function begin(body: string): number {
    const id = offsets.length;
    offsets.push(size);
    add(`${id} 0 obj\n${body}`);
    return id;
  }

  // Reserve IDs: 1 = Catalog, 2 = Pages, then for each page: (pageId, imageId, contentId)
  const pageIds: number[] = pages.map((_, i) => 3 + i * 3);

  add("%PDF-1.4\n");
  begin("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  begin(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj\n`);

  pages.forEach((p, i) => {
    const pageId = 3 + i * 3;
    const imId = pageId + 1;
    const contentId = pageId + 2;
    const draw = `q ${A4_WIDTH} 0 0 ${A4_HEIGHT} 0 0 cm /Im Do Q\n`;

    begin(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_WIDTH} ${A4_HEIGHT}] ` +
        `/Resources << /XObject << /Im ${imId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
    offsets.push(size);
    add(
      `${imId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`,
    );
    add(p.jpeg);
    add("\nendstream\nendobj\n");
    begin(`<< /Length ${draw.length} >>\nstream\n${draw}endstream\nendobj\n`);
  });

  const xref = size;
  const totalObjs = offsets.length;
  add(`xref\n0 ${totalObjs}\n0000000000 65535 f \n`);
  for (let i = 1; i < totalObjs; i++) {
    add(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  add(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}

export function canvasToJpegBytes(canvas: HTMLCanvasElement, quality = 0.94): PdfJpegPage {
  const dataUrl = canvas.toDataURL("image/jpeg", quality);
  const b64 = dataUrl.split(",")[1];
  if (!b64) throw new Error("PDF canvas encoding failed.");
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return { jpeg: bytes, width: canvas.width, height: canvas.height };
}

export function buildPdfFromCanvases(canvases: readonly HTMLCanvasElement[], quality = 0.94): Blob {
  return buildPdfFromJpegs(canvases.map((c) => canvasToJpegBytes(c, quality)));
}

export interface PdfPageCtx {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

export function createA4Page(doc: Document): PdfPageCtx {
  const canvas = doc.createElement("canvas");
  canvas.width = A4_WIDTH * A4_SCALE;
  canvas.height = A4_HEIGHT * A4_SCALE;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("PDF rendering unavailable.");
  ctx.scale(A4_SCALE, A4_SCALE);
  ctx.fillStyle = pdfInk.bg;
  ctx.fillRect(0, 0, A4_WIDTH, A4_HEIGHT);
  return { canvas, ctx };
}

export function drawRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

export function drawStrokeRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  lineWidth = 0.6,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.strokeRect(x, y, w, h);
}

export function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  opts: {
    size?: number;
    bold?: boolean;
    color?: string;
    align?: CanvasTextAlign;
  } = {},
): void {
  const size = opts.size ?? 8.5;
  ctx.fillStyle = opts.color ?? pdfInk.text;
  ctx.font = `${opts.bold ? "bold " : ""}${size}px ${PDF_FONT}`;
  ctx.textAlign = opts.align ?? "left";
  let value = text.replace(/\s+/g, " ").trim();
  if (ctx.measureText(value).width > maxWidth) {
    let lo = 0;
    let hi = value.length;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (ctx.measureText(`${value.slice(0, mid)}...`).width <= maxWidth) lo = mid;
      else hi = mid;
    }
    value = `${value.slice(0, lo)}...`;
  }
  ctx.fillText(value, x, y);
  ctx.textAlign = "left";
}

export function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  size = 8,
  maxLines = 40,
): string[] {
  ctx.font = `${size}px ${PDF_FONT}`;
  const paragraphs = text.replace(/\r/g, "").split("\n");
  const out: string[] = [];
  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      if (out.length > 0 && out[out.length - 1] !== "") out.push("");
      continue;
    }
    const words = trimmed.split(/\s+/);
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
      } else {
        if (line) out.push(line);
        line = word;
        if (out.length >= maxLines) return out;
      }
    }
    if (line) out.push(line);
    if (out.length >= maxLines) return out;
  }
  return out;
}

export function drawHeader(
  ctx: CanvasRenderingContext2D,
  kicker: string,
  title: string,
  subtitle: string,
  rightTag?: string,
): number {
  drawRect(ctx, A4_MARGIN, 22, A4_INNER_W, 2.5, pdfInk.accent);
  drawText(ctx, kicker, A4_MARGIN, 36, rightTag ? A4_INNER_W - 110 : A4_INNER_W, {
    size: 7.2,
    bold: true,
    color: pdfInk.accent,
  });
  if (rightTag) {
    drawText(ctx, rightTag, A4_MARGIN + A4_INNER_W, 36, 108, {
      size: 7.2,
      bold: true,
      color: pdfInk.textMuted,
      align: "right",
    });
  }
  drawText(ctx, title, A4_MARGIN, 56, A4_INNER_W, { size: 18, bold: true, color: pdfInk.text });
  drawText(ctx, subtitle, A4_MARGIN, 69, A4_INNER_W, { size: 7.6, color: pdfInk.textMuted });
  drawRect(ctx, A4_MARGIN, 76, A4_INNER_W, 0.85, pdfInk.border);
  return 86;
}

export function drawFooter(
  ctx: CanvasRenderingContext2D,
  left: string,
  pageNum: number,
  pageCount: number,
): void {
  drawRect(ctx, A4_MARGIN, 808, A4_INNER_W, 0.6, pdfInk.border);
  drawText(ctx, left, A4_MARGIN, 821, A4_INNER_W - 48, { size: 6.8, color: pdfInk.textMuted });
  drawText(ctx, `${pageNum} / ${pageCount}`, A4_WIDTH - A4_MARGIN, 821, 44, {
    size: 7.2,
    bold: true,
    color: pdfInk.text,
    align: "right",
  });
}

export function drawSectionBand(
  ctx: CanvasRenderingContext2D,
  title: string,
  y: number,
  rightNote?: string,
  x = A4_MARGIN,
  w = A4_INNER_W,
): number {
  drawText(ctx, title.toUpperCase(), x, y + 9, w - (rightNote ? 120 : 4), {
    size: 7.6,
    bold: true,
    color: pdfInk.text,
  });
  if (rightNote) {
    drawText(ctx, rightNote, x + w, y + 9, 118, {
      size: 6.6,
      color: pdfInk.textMuted,
      align: "right",
    });
  }
  drawRect(ctx, x, y + 12.5, w, 0.6, pdfInk.border);
  drawRect(ctx, x, y + 12.2, Math.min(28, w * 0.2), 1.3, pdfInk.accent);
  return y + 19;
}

export interface PdfKpiItem {
  label: string;
  value: string;
  sub?: string;
  tone?: "up" | "down" | "accent" | "default";
}

export function drawKpiGrid(
  ctx: CanvasRenderingContext2D,
  items: readonly PdfKpiItem[],
  x: number,
  y: number,
  w: number,
  cols = 5,
  rowH = 34,
): number {
  const rows = Math.ceil(items.length / cols);
  const cellW = w / cols;
  drawRect(ctx, x, y, w, 0.85, pdfInk.text);

  for (let r = 0; r < rows; r++) {
    const ry = y + r * rowH;
    const rowItems = items.slice(r * cols, (r + 1) * cols);
    rowItems.forEach((item, c) => {
      const cx = x + c * cellW;
      if (c > 0) {
        drawRect(ctx, cx, ry + 5, 0.45, rowH - 10, pdfInk.border);
      }
      const padX = c === 0 ? 2 : 8;
      drawText(ctx, item.label.toUpperCase(), cx + padX, ry + 11, cellW - padX - 4, {
        size: 6,
        bold: true,
        color: pdfInk.textMuted,
      });
      const color =
        item.tone === "up"
          ? pdfInk.up
          : item.tone === "down"
            ? pdfInk.down
            : item.tone === "accent"
              ? pdfInk.accent
              : pdfInk.text;
      drawText(ctx, item.value, cx + padX, ry + (item.sub ? 23.5 : 25), cellW - padX - 4, {
        size: item.sub ? 10.5 : 11,
        bold: true,
        color,
      });
      if (item.sub) {
        drawText(ctx, item.sub, cx + padX, ry + 32.5, cellW - padX - 4, {
          size: 5.9,
          color: pdfInk.textMuted,
        });
      }
    });
    drawRect(ctx, x, ry + rowH, w, r === rows - 1 ? 0.85 : 0.45, r === rows - 1 ? pdfInk.border : pdfInk.border);
  }
  return y + rows * rowH + 6;
}

export interface PdfBarItem {
  label: string;
  value: number;
  valueText?: string;
  tone?: "accent" | "up" | "down" | "muted";
}

export function drawHorizontalBars(
  ctx: CanvasRenderingContext2D,
  title: string,
  bars: readonly PdfBarItem[],
  x: number,
  y: number,
  w: number,
  rowStep = 14,
): number {
  drawText(ctx, title.toUpperCase(), x, y + 8, w, { size: 6.8, bold: true, color: pdfInk.textMuted });
  drawRect(ctx, x, y + 11.5, w, 0.55, pdfInk.border);
  drawRect(ctx, x, y + 11.2, Math.min(20, w * 0.2), 1.1, pdfInk.accent);
  const max = Math.max(...bars.map((b) => Math.abs(b.value)), 1e-6);
  const labelW = Math.min(72, w * 0.32);
  const valW = Math.min(54, w * 0.26);
  const trackX = x + labelW + 4;
  const trackW = Math.max(20, w - labelW - valW - 8);

  if (bars.length === 0) {
    drawText(ctx, "No data", x, y + 24, w, { size: 7, color: pdfInk.textMuted });
    return y + 32;
  }

  bars.forEach((bar, i) => {
    const ry = y + 24 + i * rowStep;
    drawText(ctx, bar.label, x, ry, labelW, { size: 6.8, color: pdfInk.text });
    drawRect(ctx, trackX, ry - 4.8, trackW, 4.5, pdfInk.surface);
    const barW = Math.max(bar.value !== 0 ? 1.2 : 0, (Math.abs(bar.value) / max) * trackW);
    const fill =
      bar.tone === "up"
        ? pdfInk.up
        : bar.tone === "down"
          ? pdfInk.down
          : bar.tone === "muted"
            ? pdfInk.textMuted
            : bar.value < 0
              ? pdfInk.down
              : pdfInk.accent;
    drawRect(ctx, trackX, ry - 4.8, barW, 4.5, fill);
    drawText(ctx, bar.valueText ?? bar.value.toFixed(2), x + w, ry, valW, {
      size: 6.8,
      bold: true,
      color: bar.value < 0 && !bar.tone ? pdfInk.down : pdfInk.text,
      align: "right",
    });
  });
  return y + 22 + bars.length * rowStep + 2;
}

export interface PdfLineSeries {
  label: string;
  values: readonly (number | null)[];
  color: string;
  dashed?: boolean;
}

export function drawMiniLineChart(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  dates: readonly string[],
  series: readonly PdfLineSeries[],
  opts: { baseLine?: number; unit?: string } = {},
): number {
  const padL = 32;
  const padR = 6;
  const padT = 16;
  const padB = 15;
  const plotX = x + padL;
  const plotY = y + padT;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const allVals: number[] = [];
  for (const s of series) {
    for (const v of s.values) {
      if (v !== null && Number.isFinite(v)) allVals.push(v);
    }
  }
  if (opts.baseLine !== undefined) allVals.push(opts.baseLine);
  if (dates.length < 2 || allVals.length < 2) {
    drawText(ctx, "Insufficient price history to render chart.", x + 4, y + h / 2, w - 8, {
      size: 7.5,
      color: pdfInk.textMuted,
    });
    return y + h + 4;
  }

  let minV = Math.min(...allVals);
  let maxV = Math.max(...allVals);
  if (Math.abs(maxV - minV) < 1e-6) {
    minV -= 1;
    maxV += 1;
  }
  const padV = (maxV - minV) * 0.1;
  minV -= padV;
  maxV += padV;
  const xAt = (i: number) => plotX + (i / Math.max(1, dates.length - 1)) * plotW;
  const yAt = (v: number) => plotY + ((maxV - v) / (maxV - minV)) * plotH;

  // Light horizontal gridlines & Y labels
  const ticks = [minV, (minV + maxV) / 2, maxV];
  ticks.forEach((tv) => {
    const ty = yAt(tv);
    drawRect(ctx, plotX, ty, plotW, 0.35, pdfInk.border);
    drawText(ctx, tv.toFixed(1), plotX - 4, ty + 2, padL - 6, {
      size: 6,
      color: pdfInk.textMuted,
      align: "right",
    });
  });

  if (opts.baseLine !== undefined) {
    const by = yAt(opts.baseLine);
    ctx.save();
    ctx.setLineDash([2, 2]);
    ctx.strokeStyle = pdfInk.textMuted;
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.moveTo(plotX, by);
    ctx.lineTo(plotX + plotW, by);
    ctx.stroke();
    ctx.restore();
  }

  // Series lines
  series.forEach((s) => {
    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.dashed ? 1.0 : 1.6;
    if (s.dashed) ctx.setLineDash([3, 2.2]);
    ctx.beginPath();
    let started = false;
    s.values.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) {
        started = false;
        return;
      }
      const px = xAt(i);
      const py = yAt(v);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    });
    ctx.stroke();
    ctx.restore();
  });

  // Top legend with final values
  let lx = plotX;
  series.forEach((s) => {
    const lastVal = [...s.values].reverse().find((v): v is number => v !== null && Number.isFinite(v));
    const txt = lastVal !== undefined ? `${s.label} ${lastVal.toFixed(1)}` : s.label;
    drawRect(ctx, lx, y + 5, 11, s.dashed ? 1.2 : 2.2, s.color);
    drawText(ctx, txt, lx + 14, y + 8.5, 120, { size: 6.4, bold: true, color: pdfInk.text });
    lx += Math.min(130, 32 + txt.length * 4.2);
  });
  if (opts.unit) {
    drawText(ctx, opts.unit, x + w, y + 8.5, 90, {
      size: 6,
      color: pdfInk.textMuted,
      align: "right",
    });
  }

  // Baseline axis + X date labels
  drawRect(ctx, plotX, plotY + plotH, plotW, 0.55, pdfInk.border);
  drawText(ctx, dates[0] ?? "", plotX, y + h - 3, 68, { size: 6, color: pdfInk.textMuted });
  drawText(ctx, dates[Math.floor(dates.length / 2)] ?? "", plotX + plotW / 2, y + h - 3, 68, {
    size: 6,
    color: pdfInk.textMuted,
    align: "center",
  });
  drawText(ctx, dates[dates.length - 1] ?? "", plotX + plotW, y + h - 3, 68, {
    size: 6,
    color: pdfInk.textMuted,
    align: "right",
  });

  return y + h + 6;
}

export interface PdfTableColumn {
  header: string;
  width: number;
  align?: "left" | "right";
}

export interface PdfTableCell {
  text: string;
  bold?: boolean;
  tone?: "up" | "down" | "accent" | "muted";
}

export function drawTable(
  ctx: CanvasRenderingContext2D,
  columns: readonly PdfTableColumn[],
  rows: readonly (readonly (string | PdfTableCell)[])[],
  x: number,
  y: number,
  opts: { rowH?: number; fontSize?: number; headerH?: number } = {},
): number {
  const rowH = opts.rowH ?? 14;
  const headerH = opts.headerH ?? 13.5;
  const fontSize = opts.fontSize ?? 7;
  const totalW = columns.reduce((s, c) => s + c.width, 0);

  // Header
  drawRect(ctx, x, y, totalW, headerH, pdfInk.surface);
  drawRect(ctx, x, y + headerH - 0.85, totalW, 0.85, pdfInk.border);
  let cx = x;
  for (const col of columns) {
    const tx = col.align === "right" ? cx + col.width - 3 : cx + 3;
    drawText(ctx, col.header.toUpperCase(), tx, y + headerH - 4, col.width - 6, {
      size: Math.max(5.5, fontSize - 0.7),
      bold: true,
      color: pdfInk.textMuted,
      align: col.align ?? "left",
    });
    cx += col.width;
  }

  let cy = y + headerH;
  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri]!;
    cx = x;
    row.forEach((raw, idx) => {
      const col = columns[idx];
      if (!col) return;
      const cell: PdfTableCell = typeof raw === "string" ? { text: raw } : raw;
      const tx = col.align === "right" ? cx + col.width - 3 : cx + 3;
      const color =
        cell.tone === "up"
          ? pdfInk.up
          : cell.tone === "down"
            ? pdfInk.down
            : cell.tone === "accent"
              ? pdfInk.accent
              : cell.tone === "muted"
                ? pdfInk.textMuted
                : pdfInk.text;
      drawText(ctx, cell.text, tx, cy + rowH - 4, col.width - 6, {
        size: fontSize,
        bold: cell.bold,
        color,
        align: col.align ?? "left",
      });
      cx += col.width;
    });
    drawRect(ctx, x, cy + rowH - 0.35, totalW, 0.35, pdfInk.border);
    cy += rowH;
  }
  return cy + 3;
}
