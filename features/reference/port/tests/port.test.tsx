import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActiveTickerContext, WindowStatusContext, type WindowStatus } from "@shared/ui";
import { mockFetch, PORTFOLIO, signIn } from "@shared/testing/mockFetch";
import manifest from "../manifest";
import Holdings from "../pages/Holdings";
import Closed from "../pages/Closed";
import Trades from "../pages/Trades";
import { resetPriceStore } from "@shared/market";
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

const noQuotes = {
  base: "GBP",
  quotes: {},
  missing: {},
  fx: {},
  budget: { usedToday: 0, dailyLimit: 800, noKey: false },
};
const quote = (price: string, o: Record<string, unknown> = {}) => ({
  price, previousClose: null, currency: "USD", asOf: new Date().toISOString(), source: "twelvedata", marketOpen: true, stale: false, ...o,
});
const fx = (rate: string) => ({ rate, asOf: "2026-12-10T10:00:00Z", source: "twelvedata", stale: false });

beforeEach(() => {
  resetPriceStore();
  signIn("view");
});
afterEach(() => {
  resetPriceStore();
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
    expect(sortFromOption("value")).toEqual({ key: "mktValueGbp", dir: "desc" });
    expect(sortFromOption("upnl")).toEqual({ key: "upnlGbp", dir: "desc" });
    expect(sortFromOption("nonsense")).toEqual({ key: "symbol", dir: "asc" });
  });
});

describe("PORT holdings", () => {
  const routes: Parameters<typeof mockFetch>[0] = [
    ["GET /api/portfolio/p1/positions", [msft, vod, aapl, shortPos]],
    ["GET /api/market/quotes", noQuotes],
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
    expect(headers).toEqual([
      "Symbol", "Exchange", "Name", "Ccy", "Quantity", "Avg cost", "Price", "Mkt value", "Unrealised P&L",
      "Mkt value GBP", "Unrealised GBP", "Cost", "Realised P&L",
    ]);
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
    expect(status).toMatchObject({ source: "book · no prices", rows: 4 });
  });

  it("shows market value, unrealised P&L, GBP figures and a partial GBP total", async () => {
    const vodx = pos({ securityId: "s6", symbol: "VODX", exchange: "XLON", name: "Vodafone pence", currency: "GBX", quantity: "1000", avgCost: "70" });
    const { calls } = mockFetch([
      ["GET /api/portfolio/p1/positions", [msft, vodx, shortPos, aapl]],
      [
        "GET /api/market/quotes",
        {
          base: "GBP",
          quotes: {
            s1: quote("410"),
            s3: quote("190"),
            s6: quote("72.5", { currency: "GBX", source: "manual", marketOpen: null, asOf: "2026-12-09T00:00:00Z" }),
          },
          missing: { s4: "not_covered" },
          fx: { USD: fx("0.8"), GBX: { ...fx("0.01"), source: "fixed" } },
          budget: { usedToday: 3, dailyLimit: 800, noKey: false },
        },
      ],
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    let status: WindowStatus = {};
    render(
      <WindowStatusContext.Provider value={(p) => (status = { ...status, ...p })}>
        <Holdings {...props()} />
      </WindowStatusContext.Provider>,
    );
    await screen.findByText("Microsoft");
    await screen.findByText("32,800.00"); // MSFT 41,000 USD x 0.8
    const msftRow = within(screen.getByText("Microsoft").closest("tr")!);
    expect(msftRow.getByText("41,000.00")).toBeTruthy(); // 100 x 410
    expect(msftRow.getByText("+950.00").className).toBe("up"); // (410 - 400.5) x 100
    expect(msftRow.getByText("+760.00")).toBeTruthy();
    // GBX: pence, then x 0.01 into pounds
    const gbx = within(screen.getByText("Vodafone pence").closest("tr")!);
    expect(gbx.getByText("72,500.00")).toBeTruthy();
    expect(gbx.getByText("+2,500.00")).toBeTruthy();
    expect(gbx.getByText("725.00")).toBeTruthy();
    expect(gbx.getByText("+25.00")).toBeTruthy();
    expect(gbx.getByText("M").getAttribute("title")).toBe("Typed-in close, 9 Dec 2026");
    // Short: negative value, positive P&L when the price fell
    const tsla = within(screen.getByText("Tesla").closest("tr")!);
    expect(tsla.getByText("−1,900.00").className).toBe("down");
    expect(tsla.getByText("+100.00")).toBeTruthy();
    expect(tsla.getByText("−1,520.00")).toBeTruthy();
    // Missing price
    const apple = within(screen.getByText("Apple").closest("tr")!);
    expect(apple.getAllByText("–")[0]?.getAttribute("title")).toBe("No live price on the free plan. Type a close with SEC AAPL PRICE.");
    // GBP total: 32,800 + 725 - 1,520 = 32,005 and 760 + 25 + 80 = 865, leaving AAPL out
    const total = screen.getByText("Total GBP*").closest("tr")!;
    expect(within(total).getByText("32,005.00").closest("td")?.className).toContain("ui-table__key-total");
    expect(within(total).getByText("+865.00")).toBeTruthy();
    expect(screen.getByText("Total GBP*").getAttribute("title")).toBe("Excludes 1 holding with no price");
    expect(screen.getByText("* Excludes 1 holding with no price")).toBeTruthy();
    expect(screen.getByText("Total USD")).toBeTruthy();
    expect(status.source).toMatch(/^Twelve Data · prices up to \d+ min old \+ typed-in closes$/);
    const q = calls.filter((c) => c.path.startsWith("/api/market/quotes"));
    expect(q).toHaveLength(1);
    expect(q[0]?.path).toBe("/api/market/quotes?ids=s1,s3,s4,s6&base=GBP");
  });

  it("marks stale prices and the status, and sorts by value", async () => {
    mockFetch([
      ["GET /api/portfolio/p1/positions", [msft, aapl]],
      [
        "GET /api/market/quotes",
        {
          base: "GBP",
          quotes: { s1: quote("410", { stale: true }), s4: quote("120") },
          missing: {},
          fx: { USD: fx("0.8") },
          budget: { usedToday: 0, dailyLimit: 800, noKey: false },
        },
      ],
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    let status: WindowStatus = {};
    render(
      <WindowStatusContext.Provider value={(p) => (status = { ...status, ...p })}>
        <Holdings {...props({ options: { sort: "value" } })} />
      </WindowStatusContext.Provider>,
    );
    await screen.findByText("32,800.00");
    expect(bodyRows().map(first)).toEqual(["MSFT", "AAPL"]);
    expect(within(screen.getByText("Microsoft").closest("tr")!).getByText("410.00").closest(".stale")).toBeTruthy();
    expect(status.stale).toBe(true);
    expect(screen.queryByText(/Excludes/)).toBeNull();
    expect(screen.getByText("Total GBP")).toBeTruthy();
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
    ["GET /api/market/quotes", noQuotes],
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
