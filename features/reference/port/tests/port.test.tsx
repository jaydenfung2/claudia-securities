import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActiveTickerContext, WindowStatusContext, type WindowStatus } from "@shared/ui";
import { mockFetch, PORTFOLIO, signIn } from "@shared/testing/mockFetch";
import manifest from "../manifest";
import Holdings from "../pages/Holdings";
import Closed from "../pages/Closed";
import Trades from "../pages/Trades";
import { costOf, sortFromOption, totalsByCurrency } from "../holdings";

const pos = (o: Record<string, string>) => ({
  securityId: "s1", symbol: "MSFT", exchange: "XNAS", name: "Microsoft", assetClass: "equity", currency: "USD",
  quantity: "100", avgCost: "400.5", realisedPnl: "0", updatedAt: "2026-12-10T10:00:00Z", ...o,
});
const msft = pos({});
const vod = pos({ securityId: "s2", symbol: "VOD", exchange: "XLON", name: "Vodafone", currency: "GBP", quantity: "1000", avgCost: "0.72", realisedPnl: "-12.5" });
const shortPos = pos({ securityId: "s3", symbol: "TSLA", name: "Tesla", quantity: "-10", avgCost: "200", realisedPnl: "50" });
const aapl = pos({ securityId: "s4", symbol: "AAPL", name: "Apple", quantity: "10", avgCost: "100", realisedPnl: "5" });
const closed = pos({ securityId: "s5", symbol: "OLD", name: "Old Co", quantity: "0", avgCost: "0", realisedPnl: "-30" });
const trade = (o: Record<string, unknown>) => ({
  tradeId: "t1", securityId: "s1", symbol: "MSFT", exchange: "XNAS", name: "Microsoft", currency: "USD", side: "buy",
  quantity: "100", price: "400.5", fees: "1", tradeDate: "2026-12-09", settleDate: "2026-12-11", status: "booked",
  supersedes: null, note: null, createdBy: "AB", createdAt: "2026-12-09T14:05:12Z", version: 1, ...o,
});

const props = (over: { ticker?: string | null; options?: Record<string, string> } = {}) => ({
  ticker: over.ticker ?? null,
  subpage: "",
  options: over.options ?? {},
});
const bodyRows = () => screen.getAllByRole("row").filter((r) => r.hasAttribute("data-row"));
const first = (r: HTMLElement) => within(r).getAllByRole("cell")[0]?.textContent;

beforeEach(() => signIn("view"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PORT manifest and maths", () => {
  it("declares the brief", () => {
    expect(manifest.command).toBe("PORT");
    expect(Object.keys(manifest.subpages)).toEqual(["", "CLOSED", "TRADES"]);
    expect(manifest.options).toEqual({ sort: "string" });
    expect(manifest.writes).toEqual([]);
  });

  it("computes cost exactly and totals per currency", () => {
    expect(costOf({ quantity: "1000", avgCost: "0.72" })).toEqual({ units: 72000n, scale: 2 });
    expect(totalsByCurrency([msft, vod, aapl]).map((t) => t.key)).toEqual(["GBP", "USD"]);
  });

  it("maps the sort option", () => {
    expect(sortFromOption("pnl")).toEqual({ key: "realisedPnl", dir: "desc" });
    expect(sortFromOption("nonsense")).toEqual({ key: "symbol", dir: "asc" });
  });
});

describe("PORT holdings", () => {
  const routes: Parameters<typeof mockFetch>[0] = [
    ["GET /api/portfolio/p1/positions", [msft, vod, aapl, shortPos]],
    ["GET /api/portfolio", PORTFOLIO],
  ];

  it("shows the columns, cost, minus signs, and a totals row per currency", async () => {
    mockFetch(routes);
    let status: WindowStatus = {};
    render(
      <WindowStatusContext.Provider value={(p) => (status = { ...status, ...p })}>
        <Holdings {...props()} />
      </WindowStatusContext.Provider>,
    );
    await screen.findByText("Vodafone");
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent?.replace(/[▲▼]/g, ""));
    expect(headers).toEqual(["Symbol", "Exchange", "Name", "Ccy", "Quantity", "Avg cost", "Cost", "Realised P&L"]);
    expect(bodyRows().map(first)).toEqual(["AAPL", "MSFT", "TSLA", "VOD"]);
    expect(screen.getByText("40,050.00")).toBeTruthy(); // MSFT 100 x 400.5
    expect(within(screen.getByText("Vodafone").closest("tr")!).getByText("720.00")).toBeTruthy(); // VOD 1000 x 0.72
    const vodRow = within(screen.getByText("Vodafone").closest("tr")!);
    expect(vodRow.getByText("−12.50").className).toBe("down");
    expect(within(screen.getByText("Tesla").closest("tr")!).getByText("−2,000.00")).toBeTruthy(); // short cost, U+2212
    expect(within(screen.getByText("Apple").closest("tr")!).getByText("+5.00").className).toBe("up");
    // USD: 40,050 + 1,000 - 2,000 = 39,050
    const usd = screen.getByText("Total USD").closest("tr")!;
    expect(within(usd).getByText("39,050.00").closest("td")?.className).toContain("ui-table__key-total");
    expect(within(usd).getByText("+55.00")).toBeTruthy();
    expect(screen.getByText("Total GBP")).toBeTruthy();
    expect(status).toMatchObject({ source: "book · no prices yet", rows: 4 });
  });

  it("sorts by the sort option", async () => {
    mockFetch(routes);
    render(<Holdings {...props({ options: { sort: "pnl" } })} />);
    await screen.findByText("Vodafone");
    expect(bodyRows().map(first)).toEqual(["TSLA", "AAPL", "MSFT", "VOD"]);
  });

  it("sets the active ticker on a row click", async () => {
    mockFetch(routes);
    const set = vi.fn();
    render(
      <ActiveTickerContext.Provider value={set}>
        <Holdings {...props()} />
      </ActiveTickerContext.Provider>,
    );
    await userEvent.click(await screen.findByText("Vodafone"));
    expect(set).toHaveBeenCalledWith("VOD");
  });

  it("shows loading rows first, then the empty line", async () => {
    mockFetch([["GET /api/portfolio/p1/positions", []], ["GET /api/portfolio", PORTFOLIO]]);
    render(<Holdings {...props()} />);
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
    await screen.findByText("No holdings yet. Book a trade with TRADE.");
  });

  it("shows an error with Retry", async () => {
    mockFetch([["GET /api/portfolio/p1/positions", () => ({ status: 500, body: { error: { code: "internal", message: "Boom" } } })], ["GET /api/portfolio", PORTFOLIO]]);
    render(<Holdings {...props()} />);
    await screen.findByText("Could not load holdings.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

describe("PORT closed", () => {
  it("lists only closed positions", async () => {
    mockFetch([["GET /api/portfolio/p1/positions?all=1", [msft, closed]], ["GET /api/portfolio", PORTFOLIO]]);
    render(<Closed {...props()} />);
    await screen.findByText("Old Co");
    expect(screen.queryByText("Microsoft")).toBeNull();
    expect(within(screen.getByText("Old Co").closest("tr")!).getByText("−30.00").className).toBe("down");
  });
});

describe("PORT with a ticker", () => {
  const base: Parameters<typeof mockFetch>[0] = [
    ["GET /api/portfolio/p1/positions?all=1", [msft, closed]],
    ["GET /api/portfolio/p1/trades", [trade({}), trade({ tradeId: "t0", status: "cancelled" })]],
    ["GET /api/securities/resolve/MSFT", [{ ...msft, active: true }]],
    ["GET /api/portfolio", PORTFOLIO],
  ];

  it("shows the holding and its trades, cancelled ones muted", async () => {
    const { calls } = mockFetch(base);
    render(<Holdings {...props({ ticker: "MSFT" })} />);
    await screen.findByText("Trades");
    await screen.findByText("cancelled");
    expect(screen.getAllByText("40,050.00").length).toBeGreaterThan(0);
    expect(screen.getAllByText("9 Dec 2026 14:05:12 UK")).toHaveLength(2);
    expect(screen.getByText("cancelled").closest("tr")?.className).toContain("muted");
    expect(calls.some((c) => c.path.includes("trades?limit=200&securityId=s1"))).toBe(true);
  });

  it("says Not held for a known security with no position, and still shows its trades", async () => {
    mockFetch([
      ["GET /api/portfolio/p1/positions?all=1", []],
      ["GET /api/portfolio/p1/trades", []],
      ["GET /api/securities/resolve/VOD", [{ ...vod, active: true }]],
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    render(<Holdings {...props({ ticker: "VOD" })} />);
    await screen.findByText(/Not held/);
    await screen.findByText(/No trades in VOD/);
  });

  it("says no security for an unknown ticker", async () => {
    mockFetch([["GET /api/portfolio/p1/positions?all=1", []], ["GET /api/portfolio", PORTFOLIO]]);
    render(<Holdings {...props({ ticker: "NOPE" })} />);
    await screen.findByText(/No security NOPE/);
  });
});

describe("PORT trades", () => {
  it("lists the book's trades newest first as given", async () => {
    mockFetch([
      ["GET /api/portfolio/p1/trades", [trade({ tradeId: "t2", symbol: "VOD", currency: "GBP" }), trade({})]],
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    render(<Trades {...props()} />);
    await screen.findByText("VOD");
    expect(bodyRows().map((r) => within(r).getAllByRole("cell")[1]?.textContent)).toEqual(["VOD", "MSFT"]);
  });

  it("shows the empty line", async () => {
    mockFetch([["GET /api/portfolio/p1/trades", []], ["GET /api/portfolio", PORTFOLIO]]);
    render(<Trades {...props()} />);
    await screen.findByText("No trades yet. Book one with TRADE.");
  });
});
