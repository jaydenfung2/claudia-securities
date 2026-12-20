import type {
  FilingTableEntry,
  ReportedPeriodColumn,
  ReportedRow,
  ReportedStatement,
  StatementKind,
} from "../../shared/api/fundamentals";

/**
 * Pure, zero-DOM parser and multi-filing stitcher for SEC EDGAR XBRL Renderer
 * `FilingSummary.xml` and `R*.htm` report tables.
 *
 * Preserves 100% of standard (us-gaap, ifrs-full) and company-specific custom
 * extension line items (`class="pl custom"`, `defref_<prefix>_<tag>`) in exact
 * filing presentation order.
 */

const REPORT_FILE_RE = /^R\d+\.htm$/i;

const STANDARD_TAXONOMIES: ReadonlySet<string> = new Set([
  "us-gaap",
  "ifrs-full",
  "dei",
  "srt",
  "currency",
  "invest",
  "ecd",
  "stpr",
  "country",
  "exch",
  "naics",
  "sic",
  "rr",
  "oef",
  "cef",
  "ffd",
  "fnd",
  "sbs",
  "cyd",
  "rxp",
]);

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  thinsp: " ",
  ensp: " ",
  emsp: " ",
  mdash: "—",
  ndash: "–",
  minus: "−",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  hellip: "…",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  times: "×",
  divide: "÷",
  plusmn: "±",
  deg: "°",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  sup1: "¹",
  sup2: "²",
  sup3: "³",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  dagger: "†",
  Dagger: "‡",
};

/** Decodes numeric and common named HTML/XML entities in a single pass. */
export function decodeHtmlEntities(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,10}));/g,
    (m, dec?: string, hex?: string, name?: string) => {
      if (name) {
        if (name === "nbsp") return "\u00a0";
        return NAMED_ENTITIES[name] ?? m;
      }
      const code = dec !== undefined ? Number(dec) : parseInt(hex ?? "", 16);
      if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
        return String.fromCodePoint(code);
      }
      return m;
    },
  );
}

/** Strips HTML tags, decodes entities, and normalizes whitespace. */
function cleanText(html: string): string {
  const withoutBreaks = html.replace(/<br\s*\/?>/gi, " ");
  const withoutTags = withoutBreaks.replace(/<[^>]*>/g, "");
  return decodeHtmlEntities(withoutTags)
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function xmlTag(block: string, tagName: string): string {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, "i");
  const m = re.exec(block);
  return m && m[1] !== undefined ? decodeHtmlEntities(m[1]).replace(/\u00a0/g, " ").trim() : "";
}

/** Classifies a report entry from FilingSummary.xml into a primary statement kind or OTHER. */
export function classifyStatementKind(
  shortName: string,
  longName: string,
  menuCategory: string,
  role: string,
): StatementKind {
  const cat = menuCategory.trim().toLowerCase();
  const isStatement = cat === "statements" || /\s-\s*statement\s*-\s*/i.test(longName);
  if (!isStatement) return "OTHER";

  const combined = `${shortName} ${longName}`;
  const lower = combined.toLowerCase();
  const roleLower = role.toLowerCase();

  // Check Equity before Balance Sheet / Income (e.g. "Statements of Changes in Stockholders' Equity")
  if (
    /\b(changes?\s+in\s+(?:stockholders|shareholders|partners|members|owners)?'?\s*equity|statements?\s+of\s+(?:stockholders|shareholders|partners|members|owners)?'?\s*equity|consolidated\s+statements?\s+of\s+equity)\b/i.test(
      lower,
    ) ||
    /statement.*equity/.test(roleLower) && !/balance|financialposition/.test(roleLower)
  ) {
    return "EQ";
  }

  // Cash flows
  if (/\b(cash\s+flows?|statements?\s+of\s+cash)\b/i.test(lower) || /cashflow/.test(roleLower)) {
    return "CF";
  }

  // Balance Sheet / Statement of Financial Position (IFRS)
  if (
    /\b(balance\s+sheets?|statements?\s+of\s+financial\s+position|statements?\s+of\s+condition|statements?\s+of\s+assets\s+and\s+liabilities)\b/i.test(
      lower,
    ) ||
    /(balancesheet|financialposition)/.test(roleLower)
  ) {
    return "BS";
  }

  // Combined Income + Comprehensive Income counts as IS so the filer keeps its primary Income Statement.
  const isCombinedIsCi =
    /\b(?:income|operations?|earnings|profit\s+(?:or|and)\s+loss)\s+and\s+(?:other\s+)?comprehensive\b/i.test(lower);

  // Standalone Comprehensive Income
  if (!isCombinedIsCi && /\bcomprehensive\s+(?:income|loss)\b/i.test(lower)) {
    return "CI";
  }

  // Income Statement / Operations / IFRS Profit or Loss
  if (
    /\b(statements?\s+of\s+(?:income|operations?|earnings|profit|loss)|income\s+statements?|profit\s+or\s+loss|results?\s+of\s+operations?|statements?\s+of\s+revenue)\b/i.test(
      lower,
    ) ||
    /(statementsof(?:income|operations|earnings)|incomestatement|profitorloss)/.test(roleLower)
  ) {
    return "IS";
  }

  return "OTHER";
}

/** Parses SEC EDGAR `FilingSummary.xml` into a catalog of `<Report>` entries. */
export function parseFilingSummary(xml: string): FilingTableEntry[] {
  const entries: FilingTableEntry[] = [];
  const reportRe = /<Report(?:\s[^>]*)?>([\s\S]*?)<\/Report>/gi;
  let match: RegExpExecArray | null;
  while ((match = reportRe.exec(xml)) !== null) {
    const block = match[1] ?? "";
    const htmlFile = xmlTag(block, "HtmlFileName");
    if (!htmlFile || !REPORT_FILE_RE.test(htmlFile)) continue;

    const shortName = xmlTag(block, "ShortName");
    const longName = xmlTag(block, "LongName");
    const menuCategory = xmlTag(block, "MenuCategory");
    const role = xmlTag(block, "Role");
    const isParenthetical =
      /\(\s*parenthetical\s*\)|\bparenthetical\b/i.test(shortName) ||
      /\bparenthetical\b/i.test(longName) ||
      /parenthetical/i.test(role);
    const statementKind = classifyStatementKind(shortName, longName, menuCategory, role);

    entries.push({
      shortName,
      longName,
      htmlFile,
      menuCategory,
      role,
      statementKind,
      isParenthetical,
    });
  }
  return entries;
}

/** Selects the primary (non-parenthetical) report entry for each statement kind. */
export function selectPrimaryStatements(
  catalog: FilingTableEntry[],
): Partial<Record<Exclude<StatementKind, "OTHER">, FilingTableEntry>> {
  const out: Partial<Record<Exclude<StatementKind, "OTHER">, FilingTableEntry>> = {};
  for (const entry of catalog) {
    if (entry.statementKind === "OTHER" || entry.isParenthetical) continue;
    const k = entry.statementKind;
    if (!out[k]) out[k] = entry;
  }
  return out;
}

// ---------------------------------------------------------------------- HTML table extraction

/** Extracts the inner HTML of the first `<table ... class="...report...">` (or first `<table>`). */
function extractReportTable(html: string): string | null {
  // Prefer `<table class="report">` explicitly so `authRefData` tables are never picked.
  const startRe = /<table\b[^>]*>/gi;
  let firstTableStart: { start: number; end: number } | null = null;
  let reportStart: { start: number; end: number } | null = null;
  let m: RegExpExecArray | null;
  while ((m = startRe.exec(html)) !== null) {
    const tag = m[0];
    if (!firstTableStart) firstTableStart = { start: m.index, end: m.index + tag.length };
    const cls = /\bclass\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? "";
    if (/\breport\b/i.test(cls)) {
      reportStart = { start: m.index, end: m.index + tag.length };
      break;
    }
  }
  const chosen = reportStart ?? firstTableStart;
  if (!chosen) return null;

  // Track nested <table> / </table> depth so inner tables do not truncate prematurely.
  const tokenRe = /<\/?table\b[^>]*>/gi;
  tokenRe.lastIndex = chosen.end;
  let depth = 1;
  while ((m = tokenRe.exec(html)) !== null) {
    if (/^<\/table/i.test(m[0])) {
      depth--;
      if (depth === 0) return html.slice(chosen.end, m.index);
    } else if (!/\/>$/.test(m[0])) {
      depth++;
    }
  }
  return html.slice(chosen.end);
}

interface RawCell {
  isHeader: boolean;
  attrs: string;
  inner: string;
  colspan: number;
  rowspan: number;
}

interface RawRow {
  attrs: string;
  className: string;
  cells: RawCell[];
}

function parseAttr(attrs: string, name: string): string {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const m = re.exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : "";
}

function extractRows(tableHtml: string): RawRow[] {
  const rows: RawRow[] = [];
  // Track depth of nested tables inside cells so nested <tr>s do not leak out.
  const tokenRe = /<(\/?)(table|tr|th|td)\b([^>]*)>/gi;
  let tableDepth = 0;
  let curRow: RawRow | null = null;
  let curCell: { isHeader: boolean; attrs: string; innerStart: number } | null = null;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(tableHtml)) !== null) {
    const closing = m[1] === "/";
    const tag = (m[2] ?? "").toLowerCase();
    const attrs = m[3] ?? "";

    if (tag === "table") {
      if (closing) tableDepth = Math.max(0, tableDepth - 1);
      else if (!/\/\s*$/.test(attrs)) tableDepth++;
      continue;
    }
    if (tableDepth > 0) continue;

    if (tag === "tr") {
      if (!closing) {
        curRow = { attrs, className: parseAttr(attrs, "class"), cells: [] };
        curCell = null;
      } else if (curRow) {
        if (curCell) {
          const inner = tableHtml.slice(curCell.innerStart, m.index);
          const cs = parseInt(parseAttr(curCell.attrs, "colspan"), 10);
          const rs = parseInt(parseAttr(curCell.attrs, "rowspan"), 10);
          curRow.cells.push({
            isHeader: curCell.isHeader,
            attrs: curCell.attrs,
            inner,
            colspan: Number.isFinite(cs) && cs > 0 ? cs : 1,
            rowspan: Number.isFinite(rs) && rs > 0 ? rs : 1,
          });
          curCell = null;
        }
        rows.push(curRow);
        curRow = null;
      }
      continue;
    }

    if ((tag === "th" || tag === "td") && curRow) {
      if (!closing) {
        // Handle implicitly closed previous cell
        if (curCell) {
          const inner = tableHtml.slice(curCell.innerStart, m.index);
          const cs = parseInt(parseAttr(curCell.attrs, "colspan"), 10);
          const rs = parseInt(parseAttr(curCell.attrs, "rowspan"), 10);
          curRow.cells.push({
            isHeader: curCell.isHeader,
            attrs: curCell.attrs,
            inner,
            colspan: Number.isFinite(cs) && cs > 0 ? cs : 1,
            rowspan: Number.isFinite(rs) && rs > 0 ? rs : 1,
          });
        }
        curCell = { isHeader: tag === "th", attrs, innerStart: m.index + m[0].length };
      } else if (curCell) {
        const inner = tableHtml.slice(curCell.innerStart, m.index);
        const cs = parseInt(parseAttr(curCell.attrs, "colspan"), 10);
        const rs = parseInt(parseAttr(curCell.attrs, "rowspan"), 10);
        curRow.cells.push({
          isHeader: curCell.isHeader,
          attrs: curCell.attrs,
          inner,
          colspan: Number.isFinite(cs) && cs > 0 ? cs : 1,
          rowspan: Number.isFinite(rs) && rs > 0 ? rs : 1,
        });
        curCell = null;
      }
    }
  }
  return rows;
}

// ---------------------------------------------------------------------- Header & date parsing

const MONTHS: Readonly<Record<string, string>> = {
  jan: "01", january: "01",
  feb: "02", february: "02",
  mar: "03", march: "03",
  apr: "04", april: "04",
  may: "05",
  jun: "06", june: "06",
  jul: "07", july: "07",
  aug: "08", august: "08",
  sep: "09", sept: "09", september: "09",
  oct: "10", october: "10",
  nov: "11", november: "11",
  dec: "12", december: "12",
};

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parseDateIso(text: string): string | null {
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const mdy = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/.exec(text);
  if (mdy) {
    const mm = MONTHS[(mdy[1] ?? "").toLowerCase()];
    if (mm) return `${mdy[3]}-${mm}-${String(mdy[2]).padStart(2, "0")}`;
  }
  const dmy = /\b(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/.exec(text);
  if (dmy) {
    const mm = MONTHS[(dmy[2] ?? "").toLowerCase()];
    if (mm) return `${dmy[3]}-${mm}-${String(dmy[1]).padStart(2, "0")}`;
  }
  return null;
}

function parseSpan(text: string): string {
  const m = /\b(\d+)\s*months?\b/i.exec(text);
  if (m) return `${m[1]}M`;
  if (/\byears?\s+ended\b|\b12\s*months?\b|\bannual\b|\bfiscal\s+year\b/i.test(text)) return "12M";
  if (/\bas\s+of\b/i.test(text)) return "As of";
  if (/\bquarter(?:ly)?\s+ended\b/i.test(text)) return "3M";
  return "";
}

function formatColumnDate(endDate: string, span: string, includeDay = true): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(endDate);
  if (!m) return endDate;
  const mon = MONTH_SHORT[Number(m[2]) - 1] ?? m[2];
  const day = Number(m[3]);
  const base = includeDay ? `${mon} ${day}, ${m[1]}` : `${mon} ${m[1]}`;
  if (span && span !== "As of" && span !== "12M") return `${span} ${base}`;
  return base;
}

function parseTitleAndUnit(inner: string): { title: string; unitNote: string } {
  const parts = inner
    .split(/<br\s*\/?>/gi)
    .map((chunk) => cleanText(chunk))
    .filter((s) => s.length > 0);
  if (parts.length === 0) return { title: "", unitNote: "" };
  const first = parts[0] ?? "";
  if (parts.length === 1) {
    const dash = first.split(/\s+-\s+/);
    if (dash.length >= 2) {
      return {
        title: dash[0]!.trim(),
        unitNote: dash.slice(1).join(" - ").trim(),
      };
    }
    return { title: first, unitNote: "" };
  }
  const dash = first.split(/\s+-\s+/);
  const title = dash[0]!.trim();
  const unitParts = [...dash.slice(1), ...parts.slice(1)].map((s) => s.trim()).filter(Boolean);
  return { title, unitNote: unitParts.join(", ") };
}

function expandHeaderGrid(headerRows: RawRow[]): string[][] {
  const grid: string[][] = [];
  for (let r = 0; r < headerRows.length; r++) {
    grid[r] = grid[r] ?? [];
    let c = 0;
    for (const cell of headerRows[r]!.cells) {
      while (grid[r]![c] !== undefined) c++;
      const text = cleanText(cell.inner);
      for (let dr = 0; dr < cell.rowspan; dr++) {
        grid[r + dr] = grid[r + dr] ?? [];
        for (let dc = 0; dc < cell.colspan; dc++) {
          grid[r + dr]![c + dc] = text;
        }
      }
      c += cell.colspan;
    }
  }
  return grid;
}

// ---------------------------------------------------------------------- Row & value parsing

/** Extracts the exact XBRL tag from `defref_*` in the row's label cell. */
function extractTag(inner: string): string | null {
  const ar = /showAR\(\s*this\s*,\s*['"]defref_([^'"]+)['"]/i.exec(inner);
  if (ar?.[1]) return decodeHtmlEntities(ar[1]).trim();
  const fallback = /\bdefref_([^\s'"();,<>]+)/i.exec(inner);
  return fallback?.[1] ? decodeHtmlEntities(fallback[1]).trim() : null;
}

function isCustomTag(tag: string | null, cellClass: string): boolean {
  if (/\bcustom\b/i.test(cellClass)) return true;
  if (!tag) return false;
  // Standard tags look like `us-gaap_Revenues`, `ifrs-full_Revenue`, `dei_...`, `srt_...`.
  const eq = tag.indexOf("=");
  const primary = eq >= 0 ? tag.slice(eq + 1) : tag;
  const idx = primary.indexOf("_");
  if (idx <= 0) return false;
  const prefix = primary.slice(0, idx).toLowerCase();
  return !STANDARD_TAXONOMIES.has(prefix);
}

function extractLevel(cellAttrs: string, cellInner: string): number {
  const style = `${parseAttr(cellAttrs, "style")} ${parseAttr(cellInner, "style")}`;
  let px = 0;
  const mlPx = /margin-left\s*:\s*(-?\d+(?:\.\d+)?)px/i.exec(style);
  const tiPx = /text-indent\s*:\s*(-?\d+(?:\.\d+)?)px/i.exec(style);
  const plPx = /padding-left\s*:\s*(-?\d+(?:\.\d+)?)px/i.exec(style);
  if (mlPx) {
    px = Number(mlPx[1]) + (tiPx && Number(tiPx[1]) < 0 ? Number(tiPx[1]) : 0);
  } else if (plPx) {
    px = Number(plPx[1]);
  }
  if (px > 0) return Math.min(5, Math.max(0, Math.round(px / 12)));

  const mlEm = /(?:margin-left|padding-left)\s*:\s*(\d+(?:\.\d+)?)em/i.exec(style);
  if (mlEm) return Math.min(5, Math.max(0, Math.round(Number(mlEm[1]))));

  // Leading non-breaking spaces before label text (e.g. `&#160;&#160;Label`)
  const stripped = decodeHtmlEntities(cellInner.replace(/<[^>]*>/g, ""));
  const leading = /^([\u00a0 ]+)/.exec(stripped)?.[1] ?? "";
  if (leading.length >= 2) return Math.min(5, Math.floor(leading.length / 2));
  return 0;
}

/** Strips footnote markers such as `[1]`, `[2]`, `[1],[2]` from a cell string. */
function stripFootnoteMarkers(text: string): string {
  return text.replace(/(?:\s*\[\d+\])+(?=\s|$|[.,;)])/g, "").replace(/\[\d+\]/g, "").trim();
}

/** Parses a reported financial table cell into a numeric value (or null for blank/dash/text). */
export function parseCellValue(rawHtml: string): { value: number | null; display: string } {
  // Remove hidden spans (SEC appends `<span></span>` inside numeric cells) and footnote tags
  const cleaned = cleanText(rawHtml);
  if (!cleaned) return { value: null, display: "" };

  const withoutFn = stripFootnoteMarkers(cleaned);
  // Display keeps readable text with decoded entities; dashes normalized
  if (/^(?:—|–|-|--|n\/a|none)$/i.test(withoutFn)) {
    return { value: null, display: "—" };
  }

  // Strip currency tokens, spaces, commas for numeric parsing
  let s = withoutFn
    .replace(/^(?:US\$|NT\$|CA\$|C\$|A\$|HK\$|S\$|R\$|USD|EUR|GBP|JPY|TWD|CHF|CAD|AUD|CNY|CNH|SEK|NOK|\$|€|£|¥|¢)\s*/i, "")
    .replace(/\s*(?:USD|EUR|GBP|JPY|TWD|CHF|CAD|AUD|shares|%)$/i, "")
    .trim();

  // Check negative parentheses `(1,234)` or `$(1,234)` or `(1,234)%`
  let neg = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    neg = true;
    s = s.slice(1, -1).trim();
  } else if (s.startsWith("−") || s.startsWith("-")) {
    neg = true;
    s = s.slice(1).trim();
  }
  s = s.replace(/^(?:US\$|NT\$|C\$|A\$|\$|€|£|¥)\s*/i, "").replace(/%$/, "").replace(/,/g, "").trim();

  if (!/^\d+(?:\.\d+)?$/.test(s)) {
    return { value: null, display: cleaned };
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return { value: null, display: cleaned };
  const val = neg && n !== 0 ? -n : n;
  return { value: val, display: withoutFn };
}

/** Normalizes a row label for fallback cross-filing matching. */
export function normalizeLabel(label: string): string {
  return stripFootnoteMarkers(label)
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Parses a single SEC EDGAR `R*.htm` report HTML document into a `ReportedStatement`.
 */
export function parseReportHtml(html: string): ReportedStatement {
  const tableHtml = extractReportTable(html);
  if (!tableHtml) {
    return { kind: "OTHER", title: "", unitNote: "", columns: [], rows: [] };
  }

  const rawRows = extractRows(tableHtml);
  const headerRows: RawRow[] = [];
  const dataRows: RawRow[] = [];
  let inHeader = true;
  for (const r of rawRows) {
    const hasTh = r.cells.some((c) => c.isHeader);
    if (inHeader && hasTh) headerRows.push(r);
    else {
      inHeader = false;
      dataRows.push(r);
    }
  }

  const grid = expandHeaderGrid(headerRows);
  const titleCell = headerRows[0]?.cells[0];
  const { title, unitNote } = titleCell ? parseTitleAndUnit(titleCell.inner) : { title: "", unitNote: "" };

  const numCols = grid.reduce((max, row) => Math.max(max, row.length), 0);
  const columns: ReportedPeriodColumn[] = [];
  for (let c = 1; c < numCols; c++) {
    const parts: string[] = [];
    for (let r = 0; r < grid.length; r++) {
      const txt = (grid[r]?.[c] ?? "").trim();
      if (!txt) continue;
      if (parts[parts.length - 1] !== txt) parts.push(txt);
    }
    const joined = parts.join(" ").trim();
    if (!joined) continue;
    let span = "";
    let endDate: string | null = null;
    for (const p of parts) {
      if (!span) span = parseSpan(p);
      if (!endDate) endDate = parseDateIso(p);
    }
    if (!span && endDate) span = "As of";
    const label = endDate ? formatColumnDate(endDate, span, true) : joined;
    columns.push({ label, endDate, span });
  }

  const rows: ReportedRow[] = [];
  const keyCounts = new Map<string, number>();

  for (const r of dataRows) {
    if (r.cells.length === 0) continue;
    const labelCell = r.cells[0]!;
    const label = stripFootnoteMarkers(cleanText(labelCell.inner));
    const tag = extractTag(labelCell.inner);
    const labelClass = parseAttr(labelCell.attrs, "class");
    const rowClass = r.className.toLowerCase();
    const isCustom = isCustomTag(tag, labelClass);
    const isTotal = /\b(?:reu|rou)\b/.test(rowClass);
    const isRh = /\brh\b/.test(rowClass);
    const hasStrong = /<strong\b/i.test(labelCell.inner);
    const level = extractLevel(labelCell.attrs, labelCell.inner);

    const values: (number | null)[] = [];
    const display: string[] = [];
    let hasAnyValue = false;
    let hasAnyText = false;

    for (let i = 1; i < r.cells.length; i++) {
      const cell = r.cells[i]!;
      const parsed = parseCellValue(cell.inner);
      for (let dc = 0; dc < cell.colspan; dc++) {
        values.push(parsed.value);
        display.push(parsed.display);
        if (parsed.value !== null) hasAnyValue = true;
        if (parsed.display !== "") hasAnyText = true;
      }
    }

    // Pad or trim to match header column count when columns were discovered.
    if (columns.length > 0) {
      while (values.length < columns.length) {
        values.push(null);
        display.push("");
      }
      if (values.length > columns.length) {
        values.length = columns.length;
        display.length = columns.length;
      }
    }

    if (!label && !hasAnyText) continue;

    const tagLooksAbstract = tag !== null && /(?:Abstract|LineItems|Table|Domain|Axis|RollUp)$/.test(tag);
    const isAbstract =
      isRh ||
      tagLooksAbstract ||
      (hasStrong && !hasAnyValue && !isTotal) ||
      (!tag && !hasAnyText && !isTotal);

    const baseKey = tag ?? (normalizeLabel(label) || `row-${rows.length}`);
    const seen = keyCounts.get(baseKey) ?? 0;
    keyCounts.set(baseKey, seen + 1);
    const key = seen === 0 ? baseKey : `${baseKey}#${seen + 1}`;

    rows.push({
      key,
      label: label || (tag ?? ""),
      tag,
      isCustom,
      isAbstract,
      isTotal,
      level,
      values,
      display,
    });
  }

  const isIfrs =
    rows.some((row) => row.tag?.startsWith("ifrs-full_") ?? false) ||
    /\b(?:ifrs|20-f|nt\$|twd)\b/i.test(`${title} ${unitNote}`);

  const kind = classifyStatementKind(title, `Statement - ${title}`, "Statements", "");

  return {
    kind,
    title,
    unitNote,
    columns,
    rows,
    isIfrs,
  };
}

// ---------------------------------------------------------------------- Multi-filing stitcher

export interface StitchedFilingInput {
  form: string;
  filed: string;
  reportDate: string | null;
  accession: string;
  statements: Partial<Record<Exclude<StatementKind, "OTHER">, ReportedStatement>>;
}

const STATEMENT_KINDS: readonly Exclude<StatementKind, "OTHER">[] = ["IS", "BS", "CF", "EQ", "CI"];

function columnKey(col: ReportedPeriodColumn): string {
  return `${col.endDate ?? col.label}|${col.span}`;
}

function selectColumnsForMode(
  stmt: ReportedStatement,
  kind: Exclude<StatementKind, "OTHER">,
  mode: "A" | "Q",
): number[] {
  if (mode === "A" || kind === "BS") {
    return stmt.columns.map((_, i) => i);
  }
  // In Q mode, 10-Q flow statements (IS, CF, CI, EQ) contain both 3M and 6M/9M YTD columns.
  // Prefer standalone 3M columns so periods stay comparable across quarters.
  const q3Indices = stmt.columns.map((c, i) => (c.span === "3M" ? i : -1)).filter((i) => i >= 0);
  if (q3Indices.length > 0) return q3Indices;
  return stmt.columns.map((_, i) => i);
}

/**
 * Stitches 2–4 annual (10-K/20-F) or 4–8 quarterly (10-Q) parsed filings into unified
 * multi-period as-reported statements.
 *
 * - Preserves the newest filing's exact presentation order.
 * - Matches historical rows by `key`/`tag` first and normalized label second.
 * - Preserves retired historical lines cleanly near their original section.
 * - Newest filing wins on restated/overlapping period columns.
 */
export function stitchStatements(
  filings: StitchedFilingInput[],
  mode: "A" | "Q",
): Partial<Record<Exclude<StatementKind, "OTHER">, ReportedStatement>> {
  const ordered = [...filings].sort((a, b) => {
    const da = a.reportDate ?? a.filed;
    const db = b.reportDate ?? b.filed;
    if (da !== db) return db.localeCompare(da);
    return b.filed.localeCompare(a.filed);
  });

  const out: Partial<Record<Exclude<StatementKind, "OTHER">, ReportedStatement>> = {};

  for (const kind of STATEMENT_KINDS) {
    const present = ordered
      .map((f) => ({ filing: f, stmt: f.statements[kind] }))
      .filter((x): x is { filing: StitchedFilingInput; stmt: ReportedStatement } => x.stmt !== undefined);

    if (present.length === 0) continue;

    // 1. Collect deduplicated columns (newest filing wins on overlapping period keys).
    const colMap = new Map<string, { col: ReportedPeriodColumn; filingIdx: number; srcColIdx: number }>();
    for (let fIdx = 0; fIdx < present.length; fIdx++) {
      const { filing, stmt } = present[fIdx]!;
      const indices = selectColumnsForMode(stmt, kind, mode);
      for (const srcColIdx of indices) {
        const col = stmt.columns[srcColIdx]!;
        const ck = columnKey(col);
        if (colMap.has(ck)) continue;
        colMap.set(ck, {
          col: {
            ...col,
            form: filing.form,
            accession: filing.accession,
            filed: filing.filed,
          },
          filingIdx: fIdx,
          srcColIdx,
        });
      }
    }

    // Sort columns oldest -> newest (matching SEC FA convention).
    const entries = [...colMap.values()].sort((a, b) => {
      const da = a.col.endDate ?? a.col.label;
      const db = b.col.endDate ?? b.col.label;
      if (da !== db) return da.localeCompare(db);
      return a.col.span.localeCompare(b.col.span);
    });

    const totalCols = entries.length;
    const colSlotsByFiling = new Map<number, { targetIdx: number; srcColIdx: number }[]>();
    entries.forEach((entry, targetIdx) => {
      const list = colSlotsByFiling.get(entry.filingIdx) ?? [];
      list.push({ targetIdx, srcColIdx: entry.srcColIdx });
      colSlotsByFiling.set(entry.filingIdx, list);
    });

    // 2. Seed rows from the newest filing in exact presentation order.
    const newest = present[0]!.stmt;
    const stitchedRows: ReportedRow[] = newest.rows.map((r) => {
      const values: (number | null)[] = new Array<number | null>(totalCols).fill(null);
      const display: string[] = new Array<string>(totalCols).fill("");
      for (const slot of colSlotsByFiling.get(0) ?? []) {
        values[slot.targetIdx] = r.values[slot.srcColIdx] ?? null;
        display[slot.targetIdx] = r.display[slot.srcColIdx] ?? "";
      }
      return { ...r, values, display };
    });

    // 3. Merge older filings.
    for (let fIdx = 1; fIdx < present.length; fIdx++) {
      const slots = colSlotsByFiling.get(fIdx);
      if (!slots || slots.length === 0) continue;
      const oldStmt = present[fIdx]!.stmt;
      const usedTarget = new Set<number>();

      // Build fast lookups against current stitched rows
      const keyToIdx = new Map<string, number>();
      const tagToIndices = new Map<string, number[]>();
      const labelToIndices = new Map<string, number[]>();
      stitchedRows.forEach((row, i) => {
        if (!keyToIdx.has(row.key)) keyToIdx.set(row.key, i);
        if (row.tag) {
          const list = tagToIndices.get(row.tag) ?? [];
          list.push(i);
          tagToIndices.set(row.tag, list);
        }
        const nl = normalizeLabel(row.label);
        if (nl) {
          const list = labelToIndices.get(nl) ?? [];
          list.push(i);
          labelToIndices.set(nl, list);
        }
      });

      let lastMatchIdx = -1;
      const pendingInserts: { afterIdx: number; order: number; row: ReportedRow }[] = [];
      let insertOrder = 0;

      for (const oldRow of oldStmt.rows) {
        let matchIdx: number | undefined;

        // Priority 1: exact key match
        const byKey = keyToIdx.get(oldRow.key);
        if (byKey !== undefined && !usedTarget.has(byKey)) {
          matchIdx = byKey;
        }

        // Priority 2: unused tag match
        if (matchIdx === undefined && oldRow.tag) {
          const cands = tagToIndices.get(oldRow.tag);
          if (cands) {
            matchIdx = cands.find((idx) => !usedTarget.has(idx));
          }
        }

        // Priority 3: unused normalized label match
        if (matchIdx === undefined) {
          const nl = normalizeLabel(oldRow.label);
          if (nl) {
            const cands = labelToIndices.get(nl);
            if (cands) {
              matchIdx = cands.find((idx) => !usedTarget.has(idx));
            }
          }
        }

        if (matchIdx !== undefined) {
          usedTarget.add(matchIdx);
          lastMatchIdx = matchIdx;
          const target = stitchedRows[matchIdx]!;
          for (const slot of slots) {
            target.values[slot.targetIdx] = oldRow.values[slot.srcColIdx] ?? null;
            target.display[slot.targetIdx] = oldRow.display[slot.srcColIdx] ?? "";
          }
        } else {
          // Retired historical line: preserve only if it carries data or non-empty text.
          const hasData = slots.some((slot) => {
            const d = oldRow.display[slot.srcColIdx];
            const v = oldRow.values[slot.srcColIdx];
            return v !== null && v !== undefined || (d !== undefined && d !== "" && d !== "—");
          });
          if (!hasData) continue;

          const values: (number | null)[] = new Array<number | null>(totalCols).fill(null);
          const display: string[] = new Array<string>(totalCols).fill("");
          for (const slot of slots) {
            values[slot.targetIdx] = oldRow.values[slot.srcColIdx] ?? null;
            display[slot.targetIdx] = oldRow.display[slot.srcColIdx] ?? "";
          }
          const existingKeys = new Set(stitchedRows.map((r) => r.key).concat(pendingInserts.map((p) => p.row.key)));
          let key = oldRow.key;
          let n = 2;
          while (existingKeys.has(key)) {
            key = `${oldRow.key}#h${n++}`;
          }
          pendingInserts.push({
            afterIdx: lastMatchIdx,
            order: insertOrder++,
            row: { ...oldRow, key, values, display },
          });
        }
      }

      // Insert retired rows from back to front so earlier indices stay valid.
      if (pendingInserts.length > 0) {
        pendingInserts.sort((a, b) => b.afterIdx - a.afterIdx || a.order - b.order);
        // Group consecutive inserts sharing the same afterIdx to keep their original relative order.
        let i = 0;
        while (i < pendingInserts.length) {
          const pos = pendingInserts[i]!.afterIdx;
          const group: ReportedRow[] = [];
          while (i < pendingInserts.length && pendingInserts[i]!.afterIdx === pos) {
            group.push(pendingInserts[i]!.row);
            i++;
          }
          stitchedRows.splice(pos + 1, 0, ...group);
        }
      }
    }

    // 4. Clean display labels (include day only if two columns share month+year).
    const monthYearCounts = new Map<string, number>();
    for (const e of entries) {
      if (e.col.endDate) {
        const my = `${e.col.endDate.slice(0, 7)}|${e.col.span}`;
        monthYearCounts.set(my, (monthYearCounts.get(my) ?? 0) + 1);
      }
    }
    const columns: ReportedPeriodColumn[] = entries.map((e) => {
      if (!e.col.endDate) return e.col;
      const my = `${e.col.endDate.slice(0, 7)}|${e.col.span}`;
      const dup = (monthYearCounts.get(my) ?? 0) > 1;
      return {
        ...e.col,
        label: formatColumnDate(e.col.endDate, e.col.span, dup || mode === "Q"),
      };
    });

    out[kind] = {
      kind,
      title: newest.title,
      unitNote: newest.unitNote,
      columns,
      rows: stitchedRows,
      ...(newest.htmlFile ? { htmlFile: newest.htmlFile } : {}),
      ...(newest.shortName ? { shortName: newest.shortName } : {}),
      ...(newest.isIfrs ? { isIfrs: newest.isIfrs } : {}),
    };
  }

  return out;
}
