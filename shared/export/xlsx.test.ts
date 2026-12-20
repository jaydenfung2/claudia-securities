// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildXlsx, sanitizeSheetNames, type XlsxSheet } from "./xlsx";

const decoder = new TextDecoder();

interface ZipEntryParsed {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  data: Uint8Array;
  text: string;
}

function parseZip(bytes: Uint8Array): {
  entries: Map<string, ZipEntryParsed>;
  localSigCount: number;
  cdSigCount: number;
  eocdOffset: number;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  expect(eocdOffset).toBeGreaterThanOrEqual(0);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  const entries = new Map<string, ZipEntryParsed>();
  let pos = cdOffset;
  let cdSigCount = 0;
  let localSigCount = 0;

  for (let i = 0; i < totalEntries; i++) {
    expect(view.getUint32(pos, true)).toBe(0x02014b50);
    cdSigCount++;
    const method = view.getUint16(pos + 10, true);
    const crc = view.getUint32(pos + 16, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));

    expect(view.getUint32(localOffset, true)).toBe(0x04034b50);
    localSigCount++;
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = bytes.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, {
      name,
      method,
      crc,
      compressedSize,
      uncompressedSize,
      data,
      text: decoder.decode(data),
    });

    pos += 46 + nameLen + extraLen + commentLen;
  }

  return { entries, localSigCount, cdSigCount, eocdOffset };
}

describe("xlsx writer", () => {
  it("writes a valid PKZIP STORE archive with local headers, central directory, and EOCD", () => {
    const sheets: XlsxSheet[] = [
      {
        name: "Summary",
        rows: [
          { cells: ["Metric", "FY2024", "FY2025"], header: true },
          { cells: ["Revenue", 100.5, 120.75] },
          { cells: ["Total", 221.25, null], total: true },
        ],
      },
    ];

    const bytes = buildXlsx(sheets);
    // PKZIP local file header magic: 50 4b 03 04
    expect([bytes[0], bytes[1], bytes[2], bytes[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]);

    const { entries, localSigCount, cdSigCount, eocdOffset } = parseZip(bytes);
    expect([bytes[eocdOffset], bytes[eocdOffset + 1], bytes[eocdOffset + 2], bytes[eocdOffset + 3]]).toEqual([
      0x50, 0x4b, 0x05, 0x06,
    ]);
    expect(localSigCount).toBe(6);
    expect(cdSigCount).toBe(6);

    for (const part of [
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/worksheets/sheet1.xml",
    ]) {
      const e = entries.get(part);
      expect(e, `missing ${part}`).toBeTruthy();
      expect(e!.method).toBe(0);
      expect(e!.compressedSize).toBe(e!.uncompressedSize);
    }

    const styles = entries.get("xl/styles.xml")!.text;
    expect(styles).toContain("<b/>");
    expect(styles).toContain('style="thin"');
  });

  it("encodes numbers as t=\"n\" and escapes strings with xml:space=\"preserve\" when needed", () => {
    const bytes = buildXlsx([
      {
        name: "Data",
        rows: [
          { cells: ["Metric", "Value"], header: true },
          { cells: ["R&D <test> \"quoted\" 'apos'", 42.5] },
          { cells: ["  indented", -0] },
          { cells: ["nonfinite", Number.NaN] },
          { cells: ["flag", true] },
        ],
      },
    ]);

    const { entries } = parseZip(bytes);
    const sheetXml = entries.get("xl/worksheets/sheet1.xml")!.text;

    expect(sheetXml).toContain('<c r="A1" s="1" t="inlineStr"><is><t>Metric</t></is></c>');
    expect(sheetXml).toContain(
      '<c r="A2" t="inlineStr"><is><t>R&amp;D &lt;test&gt; &quot;quoted&quot; &apos;apos&apos;</t></is></c>',
    );
    expect(sheetXml).toContain('<c r="B2" t="n"><v>42.5</v></c>');
    expect(sheetXml).toContain('<c r="A3" t="inlineStr"><is><t xml:space="preserve">  indented</t></is></c>');
    expect(sheetXml).toContain('<c r="B3" t="n"><v>0</v></c>');
    expect(sheetXml).not.toContain("NaN");
    expect(sheetXml).toContain('<c r="B5" t="b"><v>1</v></c>');
  });

  it("sanitizes, truncates to 31 chars, and deduplicates sheet names", () => {
    expect(
      sanitizeSheetNames([
        "Income [Q1]*:?/\\Statement Very Long Sheet Name",
        "Income Q1Statement Very Long Sheet Name",
        "Summary",
        "summary",
        "   ",
        "***",
      ]),
    ).toEqual([
      "Income Q1Statement Very Long Sh",
      "Income Q1Statement Very Long 2",
      "Summary",
      "summary 2",
      "Sheet5",
      "Sheet6",
    ]);
  });

  it("generates valid multi-sheet workbooks with matching workbook and content types", () => {
    const bytes = buildXlsx([
      { name: "Summary", rows: [{ cells: ["A", 1] }] },
      { name: "Income Statement", rows: [{ cells: ["Rev", 100] }] },
      { name: "Balance Sheet", rows: [{ cells: ["Assets", 200] }] },
      { name: "Cash Flow", rows: [{ cells: ["CFO", 50] }] },
      { name: "Equity", rows: [{ cells: ["Eq", 150] }] },
      { name: "Ratios", rows: [{ cells: ["GM", 0.5] }] },
    ]);

    const { entries } = parseZip(bytes);
    const workbook = entries.get("xl/workbook.xml")!.text;
    const rels = entries.get("xl/_rels/workbook.xml.rels")!.text;
    const ct = entries.get("[Content_Types].xml")!.text;

    for (let i = 1; i <= 6; i++) {
      expect(entries.has(`xl/worksheets/sheet${i}.xml`)).toBe(true);
      expect(workbook).toContain(`sheetId="${i}"`);
      expect(rels).toContain(`Target="worksheets/sheet${i}.xml"`);
      expect(ct).toContain(`PartName="/xl/worksheets/sheet${i}.xml"`);
    }
    expect(workbook).toContain('name="Income Statement"');
    expect(workbook).toContain('name="Ratios"');
  });

  it("handles an empty sheets list by emitting Sheet1", () => {
    const bytes = buildXlsx([]);
    const { entries } = parseZip(bytes);
    expect(entries.has("xl/worksheets/sheet1.xml")).toBe(true);
    expect(entries.get("xl/workbook.xml")!.text).toContain('name="Sheet1"');
  });
});
