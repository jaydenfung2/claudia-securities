import { describe, expect, it } from "vitest";
import { buildMonthMatrix, countdownLabel, filterCalendarItems, mergeCalendarItems } from "../calEngine";
import { MACRO_SCHEDULE } from "../macroSchedule";
import type { CustomCalEvent } from "../types";

describe("calEngine", () => {
  it("merges, scope-tags, deduplicates, and sorts events across all sources", () => {
    const custom: CustomCalEvent = {
      eventId: "cal_1",
      title: "NVDA GTC Keynote",
      eventDate: "2027-03-16",
      timeUk: "16:00 UK",
      category: "custom",
      impact: "high",
      symbol: "nvda",
      note: "Blackwell follow-up",
      createdBy: "JF",
      createdAt: "2026-12-19T12:00:00.000Z",
      version: 1,
    };

    const items = mergeCalendarItems({
      macroSchedule: [
        {
          id: "m1",
          date: "2027-01-27",
          timeUk: "19:00 UK",
          title: "FOMC Rate Decision",
          impact: "high",
          note: "Fed statement",
        },
        {
          id: "m1-dup",
          date: "2027-01-27",
          timeUk: "19:00 UK",
          title: "  fomc  rate decision ",
          impact: "high",
          note: "Duplicate entry",
        },
      ],
      earnings: [
        { symbol: "nvda", companyName: "NVIDIA Corp", date: "2027-02-24", time: "time-after-hours", epsForecast: "0.95" },
        { symbol: "amd", companyName: "AMD", date: "2027-02-02", time: "BMO" },
        { symbol: "msft", companyName: "Microsoft", date: "2027-01-26", time: "AMC" },
      ],
      corporateActions: [
        { id: "c1", symbol: "aapl", actionType: "dividend", date: "2027-02-09", amount: "0.26", currency: "USD" },
        { id: "c2", symbol: "tsla", actionType: "split", date: "2027-03-01", title: "TSLA Investor Day" },
      ],
      catalysts: [{ id: "k1", symbol: "NVDA", title: "Rubin ramp update", date: "2027-01-20", impact: "high" }],
      polyEvents: [
        { id: "p1", symbol: null, title: "Fed cuts in Jan 2027?", date: "2027-01-27", slug: "fed-jan-2027", role: "macro" },
        { id: "p2", symbol: "NVDA", title: "Undated poly event", date: null, slug: "undated", role: "catalyst" },
      ],
      customEvents: [custom],
      portfolioSymbols: ["NVDA", "AAPL"],
      watchlistSymbols: ["AMD"],
    });

    // Duplicate FOMC and undated Poly event are excluded.
    expect(items.filter((i) => i.title === "FOMC Rate Decision")).toHaveLength(1);
    expect(items.some((i) => i.title === "Undated poly event")).toBe(false);

    // Scope tagging: portfolio > watchlist > market.
    expect(items.find((i) => i.id === "earn:NVDA:2027-02-24")?.scope).toBe("portfolio");
    expect(items.find((i) => i.id === "earn:NVDA:2027-02-24")?.timeUk).toBe("AMC");
    expect(items.find((i) => i.id === "earn:AMD:2027-02-02")?.scope).toBe("watchlist");
    expect(items.find((i) => i.id === "earn:MSFT:2027-01-26")?.scope).toBe("market");
    expect(items.find((i) => i.id === "corp:c1")?.category).toBe("dividend");
    expect(items.find((i) => i.id === "corp:c1")?.scope).toBe("portfolio");
    expect(items.find((i) => i.id === "poly:p1")?.url).toBe("https://polymarket.com/event/fed-jan-2027");
    expect(items.find((i) => i.id === "custom:cal_1")?.scope).toBe("portfolio");

    // Chronological sorting.
    const dates = items.map((i) => i.eventDate);
    expect(dates).toEqual([...dates].sort());
  });

  it("filters by scope, category, symbol, and date range", () => {
    const items = mergeCalendarItems({
      macroSchedule: MACRO_SCHEDULE,
      earnings: [
        { symbol: "NVDA", date: "2026-12-22", time: "AMC" },
        { symbol: "MU", date: "2026-12-23", time: "AMC" },
      ],
      portfolioSymbols: ["NVDA"],
      watchlistSymbols: ["MU"],
    });

    expect(filterCalendarItems(items, { scope: "portfolio" }).every((i) => i.symbol === "NVDA")).toBe(true);
    expect(filterCalendarItems(items, { scope: "watchlist" }).map((i) => i.symbol)).toEqual(["MU"]);
    expect(filterCalendarItems(items, { category: "macro", fromDate: "2026-12-19", toDate: "2026-12-31" }).length).toBeGreaterThan(0);
    expect(filterCalendarItems(items, { symbol: "mu" }).map((i) => i.symbol)).toEqual(["MU"]);
    const withMacro = filterCalendarItems(items, { symbol: "MU", includeMacroWithSymbol: true, fromDate: "2026-12-19", toDate: "2026-12-31" });
    expect(withMacro.some((i) => i.symbol === "MU")).toBe(true);
    expect(withMacro.some((i) => i.category === "macro")).toBe(true);
  });

  it("builds a 6x7 Monday-first month grid", () => {
    // December 2026 starts on Tuesday (2026-12-01), so cell [0][0] is Monday 2026-11-30.
    const grid = buildMonthMatrix(2026, 11);
    expect(grid).toHaveLength(6);
    for (const week of grid) expect(week).toHaveLength(7);
    expect(grid[0]?.[0]).toEqual({ date: "2026-11-30", inMonth: false });
    expect(grid[0]?.[1]).toEqual({ date: "2026-12-01", inMonth: true });
    expect(grid[4]?.[3]).toEqual({ date: "2026-12-31", inMonth: true });
    expect(grid[4]?.[4]).toEqual({ date: "2027-01-01", inMonth: false });
  });

  it("formats countdown labels accurately", () => {
    expect(countdownLabel("2026-12-19", "2026-12-19")).toBe("Today");
    expect(countdownLabel("2026-12-20", "2026-12-19")).toBe("Tomorrow");
    expect(countdownLabel("2026-12-22", "2026-12-19")).toBe("T-3d");
    expect(countdownLabel("2026-12-18", "2026-12-19")).toBe("Yesterday");
    expect(countdownLabel("2026-12-17", "2026-12-19")).toBe("T+2d");
  });

  it("ships curated macro dates spanning late 2026 and full 2027", () => {
    const late2026 = MACRO_SCHEDULE.filter((e) => e.date >= "2026-12-19" && e.date <= "2026-12-31");
    const y2027 = MACRO_SCHEDULE.filter((e) => e.date.startsWith("2027-"));
    expect(late2026.length).toBeGreaterThanOrEqual(2);
    expect(y2027.length).toBeGreaterThanOrEqual(70);
    expect(y2027.some((e) => e.title.includes("FOMC"))).toBe(true);
    expect(y2027.some((e) => e.title.includes("BoE MPC"))).toBe(true);
    expect(y2027.some((e) => e.title.includes("ECB Rate"))).toBe(true);
    expect(y2027.some((e) => e.title.includes("US CPI"))).toBe(true);
    expect(y2027.some((e) => e.title.includes("Non-Farm Payrolls"))).toBe(true);
    expect(y2027.some((e) => e.title.includes("PCE"))).toBe(true);
    expect(y2027.some((e) => e.title.includes("GDP"))).toBe(true);
    expect(y2027.some((e) => e.title.includes("Treasury Auction"))).toBe(true);
  });
});
