import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OptionsContext } from "@shared/ui";
import { mockFetch, PORTFOLIO, signIn } from "@shared/testing/mockFetch";
import Graph, { readOptions } from "../pages/Graph";
import { withLiveBar } from "../calc";
import { fakeToday, fxHistory, history, mkBars, nvda, POSITION, quote, quotes, resetMarket, spy, trade, vod } from "./fixtures";

const props = (ticker: string | null, options: Record<string, string> = {}) => ({ ticker, subpage: "GP", options });
// 600 weekday closes ending 2026-12-09, close = 100 + index, so the last close is 699.
const bars = mkBars(600);
const NO_QUOTES = ["GET /api/market/quotes", quotes({})] as [string, unknown];

const base = (): Parameters<typeof mockFetch>[0] => [
  ["GET /api/listings/resolve/NVDA", [nvda]],
  ["GET /api/market/history/XNAS%3ANVDA", history(nvda, bars)],
  NO_QUOTES,
  ["GET /api/portfolio/p1/trades", []],
  ["GET /api/portfolio", PORTFOLIO],
];

const group = (name: string) => within(screen.getByRole("group", { name }));
const points = (el: Element) => (el.getAttribute("d") ?? "").match(/[ML]/g)?.length ?? 0;

beforeEach(() => {
  resetMarket();
  fakeToday();
  signIn("view");
});
afterEach(() => {
  vi.useRealTimers();
  resetMarket();
  cleanup();
  vi.unstubAllGlobals();
});

describe("SEC GP", () => {
  it("reads options with defaults and ignores bad values", () => {
    expect(readOptions({})).toEqual({ range: "1Y", bar: "1D", ma: null, ind: null, scale: "linear", target: null, gbp: false, vs: "", from: "", to: "" });
    expect(readOptions({ range: "5y", bar: "1w", ma: "50", ind: "bb", scale: "log", target: "150", ccy: "gbp", vs: "spy", from: "2026-01-01", to: "2026-06-30" })).toEqual({
      range: "5Y", bar: "1W", ma: "50", ind: "BB", scale: "log", target: 150, gbp: true, vs: "SPY", from: "2026-01-01", to: "2026-06-30",
    });
    expect(readOptions({ range: "ZZZ", bar: "9X", ma: "7", ind: "BAD", scale: "weird", target: "-5", ccy: "EUR", vs: "<script>", from: "bad" })).toEqual({
      range: "1Y", bar: "1D", ma: null, ind: null, scale: "linear", target: null, gbp: false, vs: "", from: "", to: "",
    });
  });

  it("asks for a ticker", () => {
    mockFetch([]);
    render(<Graph {...props(null)} />);
    expect(screen.getByText("Type SEC <SYMBOL> GP.")).toBeTruthy();
  });

  it("draws the chart with the summary, footnote and default range pressed", async () => {
    mockFetch(base());
    render(<Graph {...props("NVDA")} />);
    const summary = await screen.findByTestId("gp-summary");
    expect(screen.getByRole("img", { name: "NVDA price chart, 1Y" })).toBeTruthy();
    expect(screen.getAllByTestId("pc-line")).toHaveLength(1);
    expect(screen.getByTestId("pc-volume")).toBeTruthy();
    // 1Y back from 2026-12-09 starts 2025-12-09, close 100+index there.
    expect(summary.textContent).toMatch(/^1Y \+\d+\.\d%, high 699\.00, low \d+\.\d\d$/);
    expect(group("Range").getByRole("button", { name: "1Y" }).getAttribute("aria-pressed")).toBe("true");
    expect(group("Bar size").getByRole("button", { name: "1D" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Daily closes from Twelve Data, adjusted for splits, not dividends.")).toBeTruthy();
    for (const r of ["1W", "1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y", "10Y", "20Y", "MAX"]) {
      expect(group("Range").getByRole("button", { name: r })).toBeTruthy();
    }
  });

  it("dims ranges the history does not cover but keeps them clickable, and sets options on a click", async () => {
    mockFetch(base());
    const setOptions = vi.fn();
    render(
      <OptionsContext.Provider value={setOptions}>
        <Graph {...props("NVDA")} />
      </OptionsContext.Provider>,
    );
    await screen.findByTestId("gp-summary");
    const range = group("Range");
    expect(range.getByRole("button", { name: "1Y" }).className).not.toContain("sec-dim");
    expect(range.getByRole("button", { name: "5Y" }).className).toContain("sec-dim");
    await userEvent.click(range.getByRole("button", { name: "5Y" }));
    await userEvent.click(group("Bar size").getByRole("button", { name: "1M" }));
    await userEvent.click(group("Average").getByRole("button", { name: "50" }));
    await userEvent.click(group("Average").getByRole("button", { name: "Off" }));
    await userEvent.click(group("Currency").getByRole("button", { name: "GBP" }));
    expect(setOptions.mock.calls).toEqual([[{ range: "5Y" }], [{ bar: "1M" }], [{ ma: "50" }], [{ ma: null }], [{ ccy: "GBP" }]]);
  });

  it("falls back to defaults for invalid option values", async () => {
    mockFetch(base());
    render(<Graph {...props("NVDA", { range: "ZZZ", bar: "9", ma: "7" })} />);
    await screen.findByTestId("gp-summary");
    expect(group("Range").getByRole("button", { name: "1Y" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getAllByTestId("pc-line")).toHaveLength(1);
  });

  it("applies the bar size, giving fewer points", async () => {
    mockFetch(base());
    render(<Graph {...props("NVDA")} />);
    await screen.findByTestId("gp-summary");
    const daily = points(screen.getAllByTestId("pc-line")[0]!);
    cleanup();
    resetMarket();
    mockFetch(base());
    render(<Graph {...props("NVDA", { bar: "1M" })} />);
    await screen.findByTestId("gp-summary");
    const monthly = points(screen.getAllByTestId("pc-line")[0]!);
    expect(daily).toBeGreaterThan(200);
    expect(monthly).toBeGreaterThanOrEqual(12);
    expect(monthly).toBeLessThanOrEqual(14);
  });

  it("adds a moving average series", async () => {
    mockFetch(base());
    render(<Graph {...props("NVDA", { ma: "20" })} />);
    await screen.findByTestId("gp-summary");
    expect(screen.getAllByTestId("pc-line")).toHaveLength(2);
  });

  it("adds today's live quote as the last bar", async () => {
    mockFetch([...base().filter((r) => r[0] !== NO_QUOTES[0]), ["GET /api/market/quotes", quotes({ s1: quote("710", { asOf: "2026-12-10T10:00:00Z", marketOpen: true, detail: { open: "700", high: "712", low: "698", volume: "5", averageVolume: null, week52Low: null, week52High: null } }) })]]);
    render(<Graph {...props("NVDA")} />);
    await waitFor(() => expect(screen.getByTestId("gp-summary").textContent).toContain("high 712.00"));
    const last = bars[bars.length - 1]!;
    const q = quote("710", { asOf: "2026-12-09T10:00:00Z", marketOpen: true }) as Parameters<typeof withLiveBar>[1];
    expect(withLiveBar(bars, q).at(-1)).toMatchObject({ date: last.date, close: 710, high: 710 });
    const closed = quote("710", { asOf: "2026-12-09T10:00:00Z", marketOpen: false }) as Parameters<typeof withLiveBar>[1];
    expect(withLiveBar(bars, closed)).toBe(bars);
  });

  it("converts USD to GBP with the FX history", async () => {
    mockFetch([...base(), ["GET /api/market/history/FX%3AGBPUSD", fxHistory(2)]]);
    render(<Graph {...props("NVDA", { ccy: "GBP" })} />);
    await waitFor(() => expect(screen.getByTestId("gp-summary").textContent).toContain("high 349.50"));
    expect(screen.getByTestId("gp-summary").textContent).toContain("(GBP)");
    expect(screen.getByRole("img", { name: /NVDA price chart/ })).toBeTruthy();
  });

  it("converts GBX to GBP by 100, and does not load FX", async () => {
    const vodBars = mkBars(300, "2026-12-09", 100, 7250);
    const { calls } = mockFetch([
      ["GET /api/listings/resolve/VOD", [vod]],
      ["GET /api/market/history/XLON%3AVOD", history(vod, vodBars, { source: "manual" })],
      NO_QUOTES,
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    render(<Graph {...props("VOD", { ccy: "GBP" })} />);
    await waitFor(() => expect(screen.getByTestId("gp-summary").textContent).toMatch(/high 72\.50, low 72\.50 \(GBP\)/));
    expect(calls.some((c) => c.path.includes("FX"))).toBe(false);
    expect(screen.getByText("Typed-in closes only.")).toBeTruthy();
  });

  it("says so for a currency it cannot convert", async () => {
    mockFetch([
      ["GET /api/listings/resolve/NVDA", [{ ...nvda, currency: "CAD" }]],
      ["GET /api/market/history/XNAS%3ANVDA", history(nvda, bars)],
      NO_QUOTES,
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    render(<Graph {...props("NVDA", { ccy: "GBP" })} />);
    await screen.findByText("GBP is not available for CAD. Showing CAD.");
  });

  it("overlays a second ticker, both rebased to 100", async () => {
    mockFetch([
      ...base(),
      ["GET /api/listings/resolve/SPY", [spy]],
      ["GET /api/market/history/ARCX%3ASPY", history(spy, mkBars(600, "2026-12-09", 50))],
    ]);
    render(<Graph {...props("NVDA", { vs: "spy" })} />);
    await waitFor(() => expect(screen.getAllByTestId("pc-line")).toHaveLength(2));
    const lines = screen.getAllByTestId("pc-line");
    expect(lines[1]!.getAttribute("class")).toContain("pc__line--secondary");
    expect(lines[1]!.getAttribute("class")).toContain("pc__line--dashed");
    expect(screen.getByTestId("gp-summary").textContent).toMatch(/^1Y NVDA \+[\d.]+%, SPY \+[\d.]+%, rebased to 100$/);
    // Rebased values sit around 100 to about 280, never the raw 699 close.
    const axis = Array.from(document.querySelectorAll(".pc__axis-text")).map((e) => e.textContent ?? "");
    expect(axis.some((t) => t === "100.00")).toBe(true);
    expect(axis.some((t) => t === "700.00")).toBe(false);
    expect(screen.queryByTestId("pc-volume")).toBeNull();
  });

  it("shows a notice and no overlay when the vs ticker is unknown", async () => {
    mockFetch(base());
    render(<Graph {...props("NVDA", { vs: "NOPE" })} />);
    await screen.findByText("No ticker NOPE to compare. Showing NVDA alone.");
    expect(screen.getAllByTestId("pc-line")).toHaveLength(1);
  });

  it("marks booked buys and sells in range and skips the rest", async () => {
    mockFetch([
      ["GET /api/portfolio/p1/trades", [
        trade({ tradeId: "a", tradeDate: "2026-03-02", side: "buy" }),
        trade({ tradeId: "b", tradeDate: "2026-08-03", side: "sell", price: "600" }),
        trade({ tradeId: "c", tradeDate: "2026-09-01", status: "cancelled" }),
        trade({ tradeId: "d", tradeDate: "2023-01-03" }),
        trade({ tradeId: "e", tradeDate: "2026-10-01", side: "cover" }),
      ]],
      ...base().filter((r) => r[0] !== "GET /api/portfolio/p1/trades"),
    ]);
    render(<Graph {...props("NVDA")} />);
    await waitFor(() => expect(screen.getAllByTestId("pc-marker")).toHaveLength(3));
    const kinds = screen.getAllByTestId("pc-marker").map((m) => m.getAttribute("class"));
    expect(kinds.filter((k) => k?.includes("--buy"))).toHaveLength(2);
    expect(kinds.filter((k) => k?.includes("--sell"))).toHaveLength(1);
    expect(POSITION.securityId).toBe("s1");
  });

  it("shows the budget reason with the retry time", async () => {
    mockFetch([
      ["GET /api/listings/resolve/NVDA", [nvda]],
      ["GET /api/market/history/XNAS%3ANVDA", history(nvda, [], { reason: "budget", retryAfterSeconds: 40 })],
      NO_QUOTES,
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    render(<Graph {...props("NVDA")} />);
    await screen.findByText("History not loaded yet, provider limit reached. Retrying in 40 s.");
  });

  it("draws today's quote as a single point when no history is loaded", async () => {
    mockFetch([
      ["GET /api/listings/resolve/NVDA", [nvda]],
      ["GET /api/market/history/XNAS%3ANVDA", history(nvda, [], { reason: "budget", retryAfterSeconds: null })],
      ["GET /api/market/quotes", quotes({ s1: quote("500") })],
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    render(<Graph {...props("NVDA")} />);
    await screen.findByText("History not loaded yet, provider limit reached. Try again in a minute.");
    await screen.findByTestId("gp-summary");
  });

  it("shows other reasons as one line", async () => {
    mockFetch([
      ["GET /api/listings/resolve/NVDA", [nvda]],
      ["GET /api/market/history/XNAS%3ANVDA", history(nvda, bars, { reason: null, stale: true })],
      NO_QUOTES,
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    render(<Graph {...props("NVDA")} />);
    await screen.findByText("Showing an older copy of the history.");
  });
});
