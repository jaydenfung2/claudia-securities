import { describe, expect, it } from "vitest";
import { buildPdfFromJpegs } from "./canvasPdf";

async function readAscii(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  return new TextDecoder("latin1").decode(buf);
}

describe("buildPdfFromJpegs", () => {
  it("emits a valid single-page PDF-1.4 document", async () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const pdf = buildPdfFromJpegs([{ jpeg: fakeJpeg, width: 100, height: 141 }]);
    expect(pdf.type).toBe("application/pdf");
    const text = await readAscii(pdf);
    expect(text.startsWith("%PDF-1.4\n")).toBe(true);
    expect(text).toContain("/Count 1");
    expect(text).toContain("/Kids [3 0 R]");
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
  });

  it("emits a valid multi-page PDF-1.4 document", async () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const pdf = buildPdfFromJpegs([
      { jpeg: fakeJpeg, width: 100, height: 141 },
      { jpeg: fakeJpeg, width: 100, height: 141 },
    ]);
    const text = await readAscii(pdf);
    expect(text).toContain("/Count 2");
    expect(text).toContain("/Kids [3 0 R 6 0 R]");
    expect(text).toContain("/Size 9");
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
  });

  it("throws on zero pages", () => {
    expect(() => buildPdfFromJpegs([])).toThrow();
  });
});
