import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockFetch, signIn, type Call } from "@shared/testing/mockFetch";
import Price, { buildTsv, farFromLast, priceProblem, readPriceOptions } from "../pages/Price";
import { aapl, fakeToday, fxHistory, history, mkBars, nvda, quote, quotes, resetMarket, vod, detail } from "./fixtures";

const props = (ticker: string | null, options: Record<string, string> = {}) => ({ ticker, subpage: "PRICE", options });
const vodBars = [
  { date: "2026-12-08", open: 71, high: 71, low: 71, close: 71, volume: null },
  { date: "2026-12-09", open: 72.5, high: 72.5, low: 72.5, close: 72.5, volume: null },
];
const vodRoutes = (): Parameters<typeof mockFetch>[0] => [
  ["GET /api/listings/resolve/VOD", [vod]],
  ["GET /api/market/history/XLON%3AVOD", history(vod, vodBars, { source: "manual", fetchedAt: null })],
  ["GET /api/market/quotes", quotes({ s9: quote("72.5", { currency: "GBX", source: "manual", marketOpen: null, asOf: "2026-12-09T00:00:00Z" }) })],
  ["PUT /api/market/prices/s9/", (c: Call) => ({ body: { date: c.path.slice(-10), close: "73.25", source: "manual" } })],
];
const bodyRows = () => screen.getAllByRole("row").filter((r) => r.hasAttribute("data-row"));

beforeEach(() => {
  resetMarket();
  fakeToday();
  signIn("trade");
});
afterEach(() => {
  vi.useRealTimers();
  resetMarket();
  cleanup();
  vi.unstubAllGlobals();
});

describe("SEC PRICE", () => {
  it("validates typed closes and reads options with defaults", () => {
    expect(priceProblem("2026-12-10", "0", "2026-12-10")).toBe("Enter the close as a positive number.");
    expect(priceProblem("2099-01-01", "5", "2026-12-10")).toBe("The date cannot be in the future.");
    expect(priceProblem("2026-12-10", "5", "2026-12-10")).toBeNull();
    expect(readPriceOptions({})).toEqual({ days: 30, period: "D" });
    expect(readPriceOptions({ days: "250", period: "m" })).toEqual({ days: 250, period: "M" });
    expect(readPriceOptions({ days: "7", period: "X" })).toEqual({ days: 30, period: "D" });
    expect(farFromLast("100", 72.5)).toBe(38);
    expect(farFromLast("80", 72.5)).toBeNull();
    expect(farFromLast("80", null)).toBeNull();
  });

  it("asks for a ticker", () => {
    mockFetch([]);
    render(<Price {...props(null)} />);
    expect(screen.getByText("Type SEC <SYMBOL> PRICE.")).toBeTruthy();
  });

  it("lists closes newest first with change, GBP and source, and the quote panel", async () => {
    mockFetch(vodRoutes());
    render(<Price {...props("VOD")} />);
    await screen.findByText("9 Dec 2026");
    expect(bodyRows().map((r) => r.textContent)).toEqual([
      "9 Dec 202672.50+1.50+2.11%0.7250manual",
      "8 Dec 202671.00--0.7100manual",
    ]);
    await screen.findByText(/Typed-in close, 9 Dec 2026/);
    expect(screen.getByLabelText("Quote").textContent).toContain("Last72.50 GBX");
  });

  it("computes the GBP column for a USD listing from the FX history", async () => {
    mockFetch([
      ["GET /api/listings/resolve/NVDA", [nvda]],
      ["GET /api/market/history/XNAS%3ANVDA", history(nvda, mkBars(40, "2026-12-09", 100))],
      ["GET /api/market/history/FX%3AGBPUSD", fxHistory(2)],
      ["GET /api/market/quotes", quotes({ s1: quote("139", { previousClose: "138", detail }) })],
    ]);
    render(<Price {...props("NVDA")} />);
    await screen.findByText("9 Dec 2026");
    await waitFor(() => expect(bodyRows()[0]?.textContent).toBe("9 Dec 2026139.00+1.00+0.72%69.50twelvedata"));
    expect(bodyRows()).toHaveLength(30);
  });

  it("shows month-end closes with period=M and a longer window with days", async () => {
    mockFetch([
      ["GET /api/listings/resolve/NVDA", [nvda]],
      ["GET /api/market/history/XNAS%3ANVDA", history(nvda, mkBars(200, "2026-12-09", 100))],
      ["GET /api/market/history/FX%3AGBPUSD", fxHistory(2)],
      ["GET /api/market/quotes", quotes({})],
    ]);
    render(<Price {...props("NVDA", { period: "M" })} />);
    await screen.findByText("9 Dec 2026");
    const dates = bodyRows().map((r) => r.firstElementChild?.textContent);
    expect(dates.slice(0, 3)).toEqual(["9 Dec 2026", "30 Nov 2026", "30 Oct 2026"]);
    // days counts rows, so 200 trading days give about ten month-end rows.
    expect(dates.length).toBeGreaterThanOrEqual(9);
    expect(dates.length).toBeLessThanOrEqual(11);
    cleanup();
    resetMarket();
    mockFetch([
      ["GET /api/listings/resolve/NVDA", [nvda]],
      ["GET /api/market/history/XNAS%3ANVDA", history(nvda, mkBars(200, "2026-12-09", 100))],
      ["GET /api/market/history/FX%3AGBPUSD", fxHistory(2)],
      ["GET /api/market/quotes", quotes({})],
    ]);
    render(<Price {...props("NVDA", { period: "W", days: "90" })} />);
    await screen.findByText("9 Dec 2026");
    // 90 rows of weeks is more than the ~41 weeks in 200 trading days, so every week shows.
    expect(bodyRows().length).toBeGreaterThanOrEqual(40);
    expect(bodyRows().length).toBeLessThanOrEqual(42);
  });

  it("shows the entry form only for a manual listing with a security and the trade role", async () => {
    mockFetch(vodRoutes());
    render(<Price {...props("VOD")} />);
    await screen.findByLabelText("Close (GBX, pence)");
    expect(screen.getByRole("button", { name: "Save close" })).toBeTruthy();
    cleanup();
    signIn("view");
    mockFetch(vodRoutes());
    render(<Price {...props("VOD")} />);
    await screen.findByText("9 Dec 2026");
    expect(screen.queryByLabelText("Close (GBX, pence)")).toBeNull();
    expect(screen.getByText("Your role cannot do this. Needs trade.")).toBeTruthy();
    cleanup();
    signIn("trade");
    mockFetch([
      ["GET /api/listings/resolve/NVDA", [nvda]],
      ["GET /api/market/history/XNAS%3ANVDA", history(nvda, mkBars(5))],
      ["GET /api/market/history/FX%3AGBPUSD", fxHistory(2)],
      ["GET /api/market/quotes", quotes({})],
    ]);
    render(<Price {...props("NVDA")} />);
    await screen.findByText("9 Dec 2026");
    expect(screen.queryByRole("button", { name: "Save close" })).toBeNull();
    cleanup();
    mockFetch([
      ["GET /api/listings/resolve/AAPL", [aapl]],
      ["GET /api/market/history/XNAS%3AAAPL", history(aapl, mkBars(5), { source: "manual" })],
      ["GET /api/market/history/FX%3AGBPUSD", fxHistory(2)],
      ["GET /api/market/quotes", quotes({})],
    ]);
    render(<Price {...props("AAPL")} />);
    await screen.findByText("9 Dec 2026");
    expect(screen.queryByRole("button", { name: "Save close" })).toBeNull();
  });

  it("saves a typed close and reloads the history", async () => {
    const { calls } = mockFetch(vodRoutes());
    render(<Price {...props("VOD")} />);
    await userEvent.type(await screen.findByLabelText("Close (GBX, pence)"), "73.25");
    await userEvent.click(screen.getByRole("button", { name: "Save close" }));
    await screen.findByText(/Saved VOD close/);
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.path).toBe("/api/market/prices/s9/2026-12-10");
    expect(put.body).toEqual({ close: "73.25" });
    await waitFor(() => expect(calls.filter((c) => c.path.startsWith("/api/market/history/XLON")).length).toBe(2));
  });

  it("rejects a future date without calling the API", async () => {
    const { calls } = mockFetch(vodRoutes());
    render(<Price {...props("VOD")} />);
    await screen.findByText("9 Dec 2026");
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2099-01-01" } });
    await userEvent.type(screen.getByLabelText("Close (GBX, pence)"), "5{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("The date cannot be in the future.");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("warns when the close is more than 15% from the last and needs a second click", async () => {
    const { calls } = mockFetch(vodRoutes());
    render(<Price {...props("VOD")} />);
    await userEvent.type(await screen.findByLabelText("Close (GBX, pence)"), "100");
    await userEvent.click(screen.getByRole("button", { name: "Save close" }));
    await screen.findByText("This is 38% away from the last close. Check it is in pence.");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Save anyway" }));
    await screen.findByText(/Saved VOD close/);
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ close: "100" });
  });

  it("clears the warning when the close is edited", async () => {
    mockFetch(vodRoutes());
    render(<Price {...props("VOD")} />);
    const input = await screen.findByLabelText("Close (GBX, pence)");
    await userEvent.type(input, "100");
    await userEvent.click(screen.getByRole("button", { name: "Save close" }));
    await screen.findByRole("button", { name: "Save anyway" });
    await userEvent.type(input, "0");
    expect(screen.getByRole("button", { name: "Save close" })).toBeTruthy();
    expect(screen.queryByText(/away from the last close/)).toBeNull();
  });

  it("builds tab-separated text and copies it", async () => {
    const rows = [
      { date: "2026-12-09", close: 72.5, change: 1.5, changePct: 2.1127, gbp: 0.725, source: "manual" },
      { date: "2026-12-08", close: 71, change: null, changePct: null, gbp: null, source: "manual" },
    ];
    expect(buildTsv(rows, true)).toBe(
      "Date\tClose\tChange\tChange %\tGBP\tSource\n2026-12-09\t72.5\t1.5\t2.11\t0.725\tmanual\n2026-12-08\t71\t\t\t\tmanual",
    );
    expect(buildTsv(rows, false).split("\n")[0]).toBe("Date\tClose\tChange\tChange %\tSource");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    mockFetch(vodRoutes());
    render(<Price {...props("VOD")} />);
    await screen.findByText("9 Dec 2026");
    await userEvent.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByText("Copied 2 rows.");
    expect(writeText).toHaveBeenCalledWith(buildTsv([
      { date: "2026-12-09", close: 72.5, change: 1.5, changePct: (1.5 / 71) * 100, gbp: 0.725, source: "manual" },
      { date: "2026-12-08", close: 71, change: null, changePct: null, gbp: 0.71, source: "manual" },
    ], true));
  });

  it("says copy is unavailable when there is no clipboard", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    mockFetch(vodRoutes());
    render(<Price {...props("VOD")} />);
    await screen.findByText("9 Dec 2026");
    await userEvent.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByText("Copy is not available in this browser.");
  });
});
