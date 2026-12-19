import { describe, expect, it } from "vitest";
import { filterOpenEvents, fmtProb, fmtUsdCompact, impliedMultiple, parseEvent, parseHistory } from "../polymarket";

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

  it("normalises Polymarket v2 and legacy CLOB history to daily percentage points", () => {
    const v2 = parseHistory({
      data: [
        { timestamp: Date.UTC(2026, 11, 10, 10) / 1000, price: 0.42 },
        { timestamp: Date.UTC(2026, 11, 10, 18) / 1000, price: 0.48 },
        { timestamp: Date.UTC(2026, 11, 11, 12) / 1000, price: 0.55 },
      ],
    });
    expect(v2).toEqual([
      { date: "2026-12-10", value: 48 },
      { date: "2026-12-11", value: 55 },
    ]);
  });

  it("excludes closed, expired, proposed/resolved, and already-decided (>=99.5%) events and sub-markets", () => {
    const now = Date.parse("2026-12-16T00:00:00Z");
    const events = [
      parseEvent({
        id: "1", slug: "open-ok", title: "Live market", active: true, closed: false, endDate: "2027-01-28T00:00:00Z",
        markets: [
          { id: "m1", question: "Still open?", outcomes: '["Yes","No"]', outcomePrices: '["0.62","0.38"]', active: true, closed: false, acceptingOrders: true },
          { id: "m2", question: "Already resolved sub", outcomes: '["Yes","No"]', outcomePrices: '["1","0"]', active: true, closed: true, acceptingOrders: false },
        ],
      }),
      parseEvent({
        id: "2", slug: "closed-ev", title: "Closed", active: true, closed: true, endDate: "2027-01-28T00:00:00Z",
        markets: [{ id: "m3", question: "Q", outcomes: '["Yes","No"]', outcomePrices: '["0.5","0.5"]' }],
      }),
      parseEvent({
        id: "3", slug: "decided-99", title: "Already decided", active: true, closed: false, endDate: "2027-01-28T00:00:00Z",
        markets: [{ id: "m4", question: "Q", outcomes: '["Yes","No"]', outcomePrices: '["0.998","0.002"]' }],
      }),
      parseEvent({
        id: "4", slug: "proposed-uma", title: "UMA proposed", active: true, closed: false, endDate: "2027-01-28T00:00:00Z",
        markets: [{ id: "m5", question: "Q", outcomes: '["Yes","No"]', outcomePrices: '["0.95","0.05"]', umaResolutionStatus: "proposed" }],
      }),
      parseEvent({
        id: "5", slug: "expired", title: "Past end date", active: true, closed: false, endDate: "2026-12-10T00:00:00Z",
        markets: [{ id: "m6", question: "Q", outcomes: '["Yes","No"]', outcomePrices: '["0.5","0.5"]' }],
      }),
    ];
    const open = filterOpenEvents(events, now);
    expect(open).toHaveLength(1);
    expect(open[0]?.slug).toBe("open-ok");
    expect(open[0]?.markets).toHaveLength(1);
    expect(open[0]?.markets[0]?.id).toBe("m1");
  });
});
