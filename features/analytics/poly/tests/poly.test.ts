import { describe, expect, it } from "vitest";
import { fmtProb, fmtUsdCompact, impliedMultiple, parseEvent, parseHistory } from "../polymarket";

describe("POLY parsers & math", () => {
  it("parses Gamma event with JSON-encoded outcomes, prices and token IDs", () => {
    const ev = parseEvent({
      id: "100",
      slug: "fed-cut-dec",
      title: "Fed cuts 25bps in Dec?",
      volume: "12500000",
      volume24hr: 840000,
      liquidity: 500000,
      endDate: "2026-12-18T19:00:00Z",
      tags: [{ label: "Economics" }],
      markets: [
        {
          id: "m1",
          question: "Will the Fed cut by 25bps?",
          outcomes: '["Yes","No"]',
          outcomePrices: '["0.64","0.36"]',
          clobTokenIds: '["tok_yes","tok_no"]',
          volumeNum: 12500000,
          volume24hr: 840000,
          liquidityNum: 500000,
        },
      ],
    });
    expect(ev.slug).toBe("fed-cut-dec");
    expect(ev.endDate).toBe("2026-12-18");
    expect(ev.markets[0]?.yesProb).toBeCloseTo(0.64);
    expect(ev.markets[0]?.yesTokenId).toBe("tok_yes");
    expect(impliedMultiple(0.25)).toBeCloseTo(4);
    expect(fmtProb(0.642)).toBe("64.2%");
    expect(fmtUsdCompact(12_500_000)).toBe("$12.50M");
  });

  it("normalises CLOB history to daily percentage points", () => {
    const pts = parseHistory({
      history: [
        { t: Date.UTC(2026, 11, 10, 10) / 1000, p: 0.42 },
        { t: Date.UTC(2026, 11, 10, 18) / 1000, p: 0.48 },
        { t: Date.UTC(2026, 11, 11, 12) / 1000, p: 0.55 },
      ],
    });
    expect(pts).toEqual([
      { date: "2026-12-10", value: 48 },
      { date: "2026-12-11", value: 55 },
    ]);
  });
});
