/**
 * Pure TypeScript zero-dependency OOXML `.xlsx` writer using an uncompressed
 * PKZIP (STORE, method 0) archive. Produces valid workbooks readable by Excel,
 * LibreOffice, Google Sheets, and Apple Numbers.
 */

export type XlsxCell = string | number | boolean | null | undefined;

export interface XlsxRow {
  cells: XlsxCell[];
  /** Bold font style (style 3). */
  bold?: boolean;
  /** Bold header style with thin bottom border (style 1). */
  header?: boolean;
  /** Bold total style with thin top and bottom borders (style 2). */
  total?: boolean;
}

export interface XlsxSheet {
  name: string;
  rows: XlsxRow[];
  /** Optional explicit column widths in Excel character units. */
  colWidths?: number[];
}

const MAX_SHEET_NAME = 31;
const INVALID_SHEET_CHARS = /[[\]*:?/\\]/g;

const encoder = new TextEncoder();

// Standard IEEE 802.3 CRC-32 lookup table.
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = (CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function stripIllegalXmlChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x09 || c === 0x0a || c === 0x0d || c >= 0x20) out += text[i];
  }
  return out;
}

function xmlEscape(text: string): string {
  return stripIllegalXmlChars(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function colRef(index: number): string {
  let n = index;
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/** Sanitizes and deduplicates Excel worksheet names (<= 31 chars, unique case-insensitively). */
export function sanitizeSheetNames(names: string[]): string[] {
  const used = new Set<string>();
  const out: string[] = [];

  for (let i = 0; i < names.length; i++) {
    const raw = (names[i] ?? "").replace(INVALID_SHEET_CHARS, "").trim().replace(/^'+|'+$/g, "");
    const base = (raw || `Sheet${i + 1}`).slice(0, MAX_SHEET_NAME).trim() || `Sheet${i + 1}`;

    let candidate = base;
    let suffix = 2;
    while (used.has(candidate.toLowerCase())) {
      const tag = ` ${suffix++}`;
      candidate = `${base.slice(0, MAX_SHEET_NAME - tag.length).trimEnd()}${tag}`;
    }
    used.add(candidate.toLowerCase());
    out.push(candidate);
  }

  return out;
}

function rowStyleIndex(row: XlsxRow): number {
  if (row.header) return 1;
  if (row.total) return 2;
  if (row.bold) return 3;
  return 0;
}

function buildCellXml(ref: string, value: XlsxCell, style: number): string {
  const sAttr = style !== 0 ? ` s="${style}"` : "";
  if (value === null || value === undefined) {
    return style !== 0 ? `<c r="${ref}"${sAttr}/>` : "";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return style !== 0 ? `<c r="${ref}"${sAttr}/>` : "";
    }
    const normalized = Object.is(value, -0) ? 0 : value;
    return `<c r="${ref}"${sAttr} t="n"><v>${normalized}</v></c>`;
  }
  if (typeof value === "boolean") {
    return `<c r="${ref}"${sAttr} t="b"><v>${value ? 1 : 0}</v></c>`;
  }
  if (value === "") {
    return style !== 0 ? `<c r="${ref}"${sAttr}/>` : "";
  }
  const escaped = xmlEscape(value);
  const preserve = /^\s|\s$|[\r\n\t]/.test(value) ? ' xml:space="preserve"' : "";
  return `<c r="${ref}"${sAttr} t="inlineStr"><is><t${preserve}>${escaped}</t></is></c>`;
}

function estimateColWidths(sheet: XlsxSheet): number[] {
  if (sheet.colWidths && sheet.colWidths.length > 0) return sheet.colWidths;
  const widths: number[] = [];
  for (const row of sheet.rows) {
    for (let c = 0; c < row.cells.length; c++) {
      const v = row.cells[c];
      const len =
        v === null || v === undefined
          ? 0
          : typeof v === "number"
            ? String(v).length + 2
            : String(v).length;
      const cur = widths[c] ?? 0;
      if (len > cur) widths[c] = len;
    }
  }
  return widths.map((w, i) => {
    const min = i === 0 ? 18 : 10;
    const max = i === 0 ? 52 : 24;
    return Math.min(max, Math.max(min, w + 2));
  });
}

function buildWorksheetXml(sheet: XlsxSheet): string {
  const widths = estimateColWidths(sheet);
  const colsXml =
    widths.length > 0
      ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`
      : "";

  const rowsXml = sheet.rows
    .map((row, rIdx) => {
      const style = rowStyleIndex(row);
      const cellsXml = row.cells
        .map((cell, cIdx) => buildCellXml(`${colRef(cIdx)}${rIdx + 1}`, cell, style))
        .filter((s) => s.length > 0)
        .join("");
      return `<row r="${rIdx + 1}">${cellsXml}</row>`;
    })
    .join("");

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    colsXml +
    `<sheetData>${rowsXml}</sheetData>` +
    `</worksheet>`
  );
}

function buildContentTypesXml(sheetCount: number): string {
  const overrides = Array.from(
    { length: sheetCount },
    (_, i) =>
      `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  ).join("");

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    overrides +
    `</Types>`
  );
}

const ROOT_RELS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
  `</Relationships>`;

function buildWorkbookXml(sheetNames: string[]): string {
  const sheetsXml = sheetNames
    .map(
      (name, i) =>
        `<sheet name="${xmlEscape(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
    )
    .join("");

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets>${sheetsXml}</sheets>` +
    `</workbook>`
  );
}

function buildWorkbookRelsXml(sheetCount: number): string {
  const sheetRels = Array.from(
    { length: sheetCount },
    (_, i) =>
      `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
  ).join("");
  const stylesRel = `<Relationship Id="rId${sheetCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`;

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    sheetRels +
    stylesRel +
    `</Relationships>`
  );
}

const STYLES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<fonts count="2">` +
  `<font><sz val="11"/><name val="Calibri"/></font>` +
  `<font><b/><sz val="11"/><name val="Calibri"/></font>` +
  `</fonts>` +
  `<fills count="2">` +
  `<fill><patternFill patternType="none"/></fill>` +
  `<fill><patternFill patternType="gray125"/></fill>` +
  `</fills>` +
  `<borders count="3">` +
  `<border><left/><right/><top/><bottom/><diagonal/></border>` +
  `<border><left/><right/><top/><bottom style="thin"/><diagonal/></border>` +
  `<border><left/><right/><top style="thin"/><bottom style="thin"/><diagonal/></border>` +
  `</borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="4">` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
  `<xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/>` +
  `<xf numFmtId="0" fontId="1" fillId="0" borderId="2" xfId="0" applyFont="1" applyBorder="1"/>` +
  `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
  `</cellXfs>` +
  `</styleSheet>`;

interface ZipEntry {
  name: string;
  data: Uint8Array;
}

function buildZipStore(entries: ZipEntry[]): Uint8Array {
  // Deterministic DOS timestamp: 2025-01-01 00:00:00
  const dosTime = 0x0000;
  const dosDate = ((2025 - 1980) << 9) | (1 << 5) | 1;
  const utf8Flag = 0x0800;

  const prepared = entries.map((entry) => {
    const nameBytes = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    return { nameBytes, data: entry.data, crc };
  });

  let localTotal = 0;
  let cdTotal = 0;
  for (const p of prepared) {
    localTotal += 30 + p.nameBytes.length + p.data.length;
    cdTotal += 46 + p.nameBytes.length;
  }

  const out = new Uint8Array(localTotal + cdTotal + 22);
  const view = new DataView(out.buffer);
  const offsets: number[] = [];

  let pos = 0;
  for (const p of prepared) {
    offsets.push(pos);
    // Local file header (signature 0x04034b50)
    view.setUint32(pos, 0x04034b50, true);
    view.setUint16(pos + 4, 20, true); // version needed to extract
    view.setUint16(pos + 6, utf8Flag, true); // general purpose bit flag (UTF-8)
    view.setUint16(pos + 8, 0, true); // compression method: STORE (0)
    view.setUint16(pos + 10, dosTime, true);
    view.setUint16(pos + 12, dosDate, true);
    view.setUint32(pos + 14, p.crc, true);
    view.setUint32(pos + 18, p.data.length, true); // compressed size
    view.setUint32(pos + 22, p.data.length, true); // uncompressed size
    view.setUint16(pos + 26, p.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true); // extra field length
    pos += 30;
    out.set(p.nameBytes, pos);
    pos += p.nameBytes.length;
    out.set(p.data, pos);
    pos += p.data.length;
  }

  const cdStart = pos;
  for (let i = 0; i < prepared.length; i++) {
    const p = prepared[i]!;
    // Central directory file header (signature 0x02014b50)
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 20, true); // version made by
    view.setUint16(pos + 6, 20, true); // version needed to extract
    view.setUint16(pos + 8, utf8Flag, true);
    view.setUint16(pos + 10, 0, true); // STORE (0)
    view.setUint16(pos + 12, dosTime, true);
    view.setUint16(pos + 14, dosDate, true);
    view.setUint32(pos + 16, p.crc, true);
    view.setUint32(pos + 20, p.data.length, true);
    view.setUint32(pos + 24, p.data.length, true);
    view.setUint16(pos + 28, p.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true); // extra field length
    view.setUint16(pos + 32, 0, true); // file comment length
    view.setUint16(pos + 34, 0, true); // disk number start
    view.setUint16(pos + 36, 0, true); // internal file attributes
    view.setUint32(pos + 38, 0, true); // external file attributes
    view.setUint32(pos + 42, offsets[i]!, true); // relative offset of local header
    pos += 46;
    out.set(p.nameBytes, pos);
    pos += p.nameBytes.length;
  }

  // End of central directory record (signature 0x06054b50)
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true); // disk number
  view.setUint16(pos + 6, 0, true); // disk with central directory
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, cdTotal, true);
  view.setUint32(pos + 16, cdStart, true);
  view.setUint16(pos + 20, 0, true); // comment length

  return out;
}

/** Builds a valid `.xlsx` workbook byte array from one or more sheets. */
export function buildXlsx(sheets: XlsxSheet[]): Uint8Array {
  const safeSheets: XlsxSheet[] = sheets.length > 0 ? sheets : [{ name: "Sheet1", rows: [] }];
  const names = sanitizeSheetNames(safeSheets.map((s) => s.name));

  const entries: ZipEntry[] = [
    { name: "[Content_Types].xml", data: encoder.encode(buildContentTypesXml(safeSheets.length)) },
    { name: "_rels/.rels", data: encoder.encode(ROOT_RELS_XML) },
    { name: "xl/workbook.xml", data: encoder.encode(buildWorkbookXml(names)) },
    { name: "xl/_rels/workbook.xml.rels", data: encoder.encode(buildWorkbookRelsXml(safeSheets.length)) },
    { name: "xl/styles.xml", data: encoder.encode(STYLES_XML) },
    ...safeSheets.map((sheet, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: encoder.encode(buildWorksheetXml(sheet)),
    })),
  ];

  return buildZipStore(entries);
}

/** Builds an `.xlsx` workbook and triggers a browser download. */
export function downloadXlsx(filename: string, sheets: XlsxSheet[]): void {
  const bytes = buildXlsx(sheets);
  const safeName = filename.toLowerCase().endsWith(".xlsx") ? filename : `${filename}.xlsx`;
  const blob = new Blob([new Uint8Array(bytes)], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = safeName;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
