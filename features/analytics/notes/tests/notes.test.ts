import { describe, expect, it } from "vitest";
import {
  countCharsAndWords,
  filterUnifiedNotes,
  isSafeHttpUrl,
  normalizeSymbols,
  normalizeTags,
  normalizeUnifiedNotes,
} from "../notesLib";

describe("notesLib normalization helpers", () => {
  it("normalizes tags, symbols, URLs, and word counts", () => {
    expect(normalizeTags("#Macro, AI, macro ,  ")).toEqual(["macro", "ai"]);
    expect(normalizeSymbols("nvda, aapl  NVDA")).toEqual(["NVDA", "AAPL"]);
    expect(countCharsAndWords("Hello   world\nagain")).toEqual({ chars: 19, words: 3 });
    expect(countCharsAndWords("   ")).toEqual({ chars: 3, words: 0 });
    expect(isSafeHttpUrl("https://example.com")).toBe(true);
    expect(isSafeHttpUrl("http://example.com")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
  });

  it("normalizes and filters unified feed across all 5 sources sorted newest first", () => {
    const unified = normalizeUnifiedNotes({
      notesDocs: [
        {
          noteId: "ntd_1",
          title: "Desk note",
          body: "Check AAPL margins",
          folder: "desk",
          tags: ["q4"],
          symbols: ["AAPL"],
          pinned: false,
          archivedAt: null,
          createdBy: "RS",
          updatedBy: "PM",
          createdAt: "2026-12-01T10:00:00Z",
          updatedAt: "2026-12-05T12:00:00Z",
          version: 2,
        },
      ],
      thesisMemos: [
        {
          memoId: "thm_1",
          symbol: "NVDA",
          stance: "long",
          conviction: 5,
          targetPrice: 190,
          bullCase: "Blackwell ramp",
          baseCase: "",
          bearCase: "",
          variantPerception: "Gross margin floor",
          keyRisks: "",
          killCriteria: "",
          createdBy: "JF",
          createdAt: "2026-12-04T09:00:00Z",
          version: 1,
        },
      ],
      ernNotes: [
        {
          noteId: "ern_1",
          symbol: "NVDA",
          fiscalPeriod: "Q3 FY27",
          stance: "bullish",
          note: "Beat and raise.",
          createdBy: "RS",
          createdAt: "2026-12-06T08:00:00Z",
          version: 1,
        },
      ],
      macroNotes: [
        {
          noteId: "mcr_1",
          regime: "rates",
          title: "Gilt curve steepener",
          body: "2s10s moving higher.",
          createdBy: "PM",
          createdAt: "2026-12-02T11:00:00Z",
          version: 1,
        },
      ],
      newsPins: [
        {
          pinId: "nws_1",
          ticker: "AAPL",
          title: "Services hit record",
          url: "https://example.com/news",
          source: "Reuters",
          publishedAt: null,
          sentiment: "bull",
          note: "Positive read-through",
          createdBy: "JF",
          createdAt: "2026-12-03T15:00:00Z",
          version: 1,
        },
      ],
    });

    expect(unified.map((u) => u.source)).toEqual(["ERN", "NOTES", "THESIS", "NEWS", "MACRO"]);
    expect(filterUnifiedNotes(unified, { symbol: "NVDA" }).map((u) => u.source)).toEqual(["ERN", "THESIS"]);
    expect(filterUnifiedNotes(unified, { source: "NEWS" }).map((u) => u.id)).toEqual(["nws_1"]);
    expect(filterUnifiedNotes(unified, { author: "pm" }).map((u) => u.source)).toEqual(["NOTES", "MACRO"]);
    expect(filterUnifiedNotes(unified, { q: "steepener" }).map((u) => u.source)).toEqual(["MACRO"]);
  });
});
