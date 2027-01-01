import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActiveTickerContext, OpenCommandContext, WindowStatusContext, type WindowStatus } from "@shared/ui";
import { mockFetch, PORTFOLIO, signIn } from "@shared/testing/mockFetch";
import manifest from "../manifest";
import Holdings from "../pages/Holdings";
import Closed from "../pages/Closed";
import Trades from "../pages/Trades";
import Settings from "../pages/Settings";
import { resetPriceStore } from "@shared/market";
import { costOf, priceStatus, sortFromOption, totalsByCurrency } from "../holdings";

const pos = (o: Record<string, string>) => ({
  securityId: "s1", symbol: "MSFT", exchange: "XNAS", name: "Microsoft", assetClass: "equity", currency: "USD",
  quantity: "100", avgCost: "400.5", realisedPnl: "0", updatedAt: "2026-12-10T10:00:00Z", ...o,
});
const msft = pos({});
const vod = pos({ securityId: "s2", symbol: "VOD", exchange: "XLON", name: "Vodafone", currency: "GBP", quantity: "1000", avgCost: "0.72", realisedPnl: "-12.5" });
const aapl = pos({ securityId: "s4", symbol: "AAPL", name: "Apple", quantity: "10", avgCost: "100", realisedPnl: "5" });
const closed = pos({ securityId: "s5", symbol: "OLD", name: "Old Co", quantity: "0", avgCost: "0", realisedPnl: "-30" });
const trade = (o: Record<string, unknown>) => ({
  tradeId: "t1", securityId: "s1", symbol: "MSFT", exchange: "XNAS", name: "Microsoft", currency: "USD", side: "buy",
  quantity: "10", price: "100", fees: "0", tradeDate: "2026-12-09", settleDate: "2026-12-11", status: "booked",
  supersedes: null, note: null, fxRate: "0.8", settlementCurrency: "GBP", sizingMode: "gbp_notional",
  execPriceSource: "yahoo", linkedTradeId: null, createdBy: "AB", createdAt: "2026-12-09T14:05:12Z", version: 1, ...o,
});

const props = (over: { ticker?: string | null; options?: Record<string, string> } = {}) => ({
  ticker: over.ticker ?? null,
  subpage: "",
  options: over.options ?? {},
});

const noQuotes = {
  base: "GBP",
  quotes: {},
  missing: {},
  fx: {},
  budget: { usedToday: 0, dailyLimit: 800, noKey: false },
};
const quote = (price: string, o: Record<string, unknown> = {}) => ({
  price, previousClose: null, currency: "USD", asOf: new Date().toISOString(), source: "yahoo", marketOpen: true, stale: false, ...o,
});
const fx = (rate: string) => ({ rate, asOf: "2026-12-10T10:00:00Z", source: "yahoo", stale: false });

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
  it("declares the updated subpages and writes", () => {
    expect(manifest.command).toBe("PORT");
    expect(Object.keys(manifest.subpages)).toEqual(["", "CLOSED", "TRADES", "SETTINGS"]);
    expect(manifest.options).toEqual({ sort: "string" });
    expect(manifest.writes).toEqual(["portfolios"]);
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

  it("labels Yahoo Finance live quotes in status bar", () => {
    const st = priceStatus(
      [msft],
      { quotes: { s1: quote("100") as never }, missing: {}, fx: {}, loaded: true },
      null,
    );
    expect(st.source).toMatch(/^Yahoo Finance/);
  });
});

describe("PORT dashboard", () => {
  it("renders KPI strip with separate Short Proceeds, holdings, Cash & FX, and quick trade actions", async () => {
    const tBuy = trade({});
    const tShort = trade({ tradeId: "t2", securityId: "s3", symbol: "TSLA", side: "short", quantity: "5", price: "50", fxRate: "0.8" });
    mockFetch([
      ["GET /api/portfolio/p1/positions?all=1", [msft, pos({ securityId: "s3", symbol: "TSLA", quantity: "-5", avgCost: "50" })]],
      ["GET /api/portfolio/p1/trades?limit=200", [tBuy, tShort]],
      ["GET /api/market/quotes", { base: "GBP", quotes: { s1: quote("110"), s3: quote("45") }, missing: {}, fx: { USD: fx("0.8") }, budget: { usedToday: 0, dailyLimit: 800, noKey: false } }],
      ["GET /api/market/history/", { listingId: "XNAS:MSFT", currency: "USD", bars: [], source: "yahoo", fetchedAt: null, stale: false, reason: null, retryAfterSeconds: null }],
      ["GET /api/listings/resolve/", []],
      ["GET /api/portfolio", [{ ...PORTFOLIO[0], startingCapital: "10000", benchmarkSymbol: "SPY", version: 1 }]],
    ]);
    const openCmd = vi.fn();
    let status: WindowStatus = {};
    render(
      <WindowStatusContext.Provider value={(p) => (status = { ...status, ...p })}>
        <OpenCommandContext.Provider value={openCmd}>
          <Holdings {...props()} />
        </OpenCommandContext.Provider>
      </WindowStatusContext.Provider>,
    );
    await screen.findByText("Holdings (2)");
    const kpi = screen.getByTestId("port-kpi-strip");
    expect(within(kpi).getByText("Free Cash")).toBeTruthy();
    expect(within(kpi).getByText("Short Proceeds")).toBeTruthy();
    expect(within(kpi).getByText("£9,200.00")).toBeTruthy(); // 10000 - 10*100*0.8
    expect(within(kpi).getByText("£200.00")).toBeTruthy(); // 5*50*0.8 segregated short proceeds
    await waitFor(() => expect(status.rows).toBe(2));

    const msftRow = screen.getByRole("button", { name: "MSFT" }).closest("tr")!;
    await userEvent.click(within(msftRow).getByRole("button", { name: "Close" }));
    expect(openCmd).toHaveBeenCalledWith("TRADE", { ticker: "MSFT", options: { side: "sell", qty: "10" } });
  });

  it("shows empty state with KPI strip when no trades exist", async () => {
    mockFetch([
      ["GET /api/portfolio/p1/positions?all=1", []],
      ["GET /api/portfolio/p1/trades?limit=200", []],
      ["GET /api/listings/resolve/", []],
      ["GET /api/portfolio", [{ ...PORTFOLIO[0], startingCapital: "10000", benchmarkSymbol: "SPY", version: 1 }]],
    ]);
    render(<Holdings {...props()} />);
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
    await screen.findByText("No holdings yet. Book a trade with TRADE.");
    expect(screen.getByTestId("port-kpi-strip")).toBeTruthy();
  });

  it("shows an error with Retry", async () => {
    mockFetch([
      ["GET /api/portfolio/p1/positions?all=1", () => ({ status: 500, body: { error: { code: "internal", message: "Boom" } } })],
      ["GET /api/portfolio/p1/trades?limit=200", []],
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    render(<Holdings {...props()} />);
    await screen.findByText("Could not load holdings.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

describe("PORT closed, trades, settings, and ticker view", () => {
  it("lists closed positions with GBP realised P&L", async () => {
    mockFetch([
      ["GET /api/portfolio/p1/positions?all=1", [msft, closed]],
      ["GET /api/portfolio/p1/trades?limit=200", []],
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    const setTicker = vi.fn();
    render(
      <ActiveTickerContext.Provider value={setTicker}>
        <Closed {...props()} />
      </ActiveTickerContext.Provider>,
    );
    await screen.findByText("Old Co");
    expect(screen.queryByText("Microsoft")).toBeNull();
  });

  it("updates portfolio settings via PATCH /api/portfolio/:id", async () => {
    signIn("pm");
    const { calls } = mockFetch([
      ["GET /api/portfolio", [{ ...PORTFOLIO[0], startingCapital: "10000", inceptionDate: "2026-10-26", benchmarkSymbol: "SPY", version: 1 }]],
      ["PATCH /api/portfolio/p1", () => ({ status: 200, body: { ...PORTFOLIO[0], startingCapital: "20000", inceptionDate: "2026-10-26", benchmarkSymbol: "QQQ", version: 2 } })],
    ]);
    render(<Settings {...props()} />);
    const cap = await screen.findByLabelText("Starting capital (GBP)");
    await userEvent.clear(cap);
    await userEvent.type(cap, "20000");
    await userEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await screen.findByText(/Saved settings/);
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toMatchObject({ version: 1, startingCapital: "20000" });
  });

  it("shows the holding and its non-cancelled trades on ticker view", async () => {
    const { calls } = mockFetch([
      ["GET /api/portfolio/p1/positions?all=1", [msft, closed]],
      ["GET /api/portfolio/p1/trades", [trade({}), trade({ tradeId: "t0", status: "cancelled" })]],
      ["GET /api/securities/resolve/MSFT", [{ ...msft, active: true }]],
      ["GET /api/market/quotes", noQuotes],
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    render(<Holdings {...props({ ticker: "MSFT" })} />);
    await screen.findByText("Trades");
    expect(screen.getByText("booked")).toBeTruthy();
    expect(screen.queryByText("cancelled")).toBeNull();
    expect(calls.some((c) => c.path.includes("trades?limit=200&securityId=s1"))).toBe(true);
  });

  it("lists the book's trades newest first", async () => {
    mockFetch([
      ["GET /api/portfolio/p1/trades", [trade({ tradeId: "t2", symbol: "VOD", currency: "GBP" }), trade({})]],
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    render(<Trades {...props()} />);
    await screen.findByText("VOD");
    expect(screen.getAllByRole("row").filter((r) => r.hasAttribute("data-row")).map((r) => within(r).getAllByRole("cell")[1]?.textContent)).toEqual(["VOD", "MSFT"]);
  });

  it("exports pure-ASCII holdings (with cash/FX), full NAV history, and trades CSVs from PORT", async () => {
    const captured: { filename: string; text: string }[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const origClick = HTMLAnchorElement.prototype.click;
    const blobs = new Map<string, Blob>();
    URL.createObjectURL = vi.fn((blob: Blob) => {
      const id = `blob:test-${blobs.size}`;
      blobs.set(id, blob);
      return id;
    });
    URL.revokeObjectURL = vi.fn();
    HTMLAnchorElement.prototype.click = vi.fn(function (this: HTMLAnchorElement) {
      const blob = blobs.get(this.href);
      if (blob) {
        void blob.text().then((text) => captured.push({ filename: this.download, text }));
      }
    });

    try {
      const tBuy = trade({ tradeDate: "2026-12-01" });
      const tShort = trade({ tradeId: "t2", securityId: "s3", symbol: "TSLA", side: "short", quantity: "5", price: "50", fxRate: "0.8", tradeDate: "2026-12-02" });
      const histBars = [
        { date: "2026-12-01", open: 100, high: 100, low: 100, close: 100, volume: null },
        { date: "2026-12-02", open: 105, high: 105, low: 105, close: 105, volume: null },
        { date: "2026-12-10", open: 110, high: 110, low: 110, close: 110, volume: null },
      ];
      mockFetch([
        ["GET /api/portfolio/p1/positions?all=1", [msft, pos({ securityId: "s3", symbol: "TSLA", quantity: "-5", avgCost: "50" })]],
        ["GET /api/portfolio/p1/trades?limit=200", [tBuy, tShort]],
        ["GET /api/market/quotes", { base: "GBP", quotes: { s1: quote("110"), s3: quote("45") }, missing: {}, fx: { USD: fx("0.8") }, budget: { usedToday: 0, dailyLimit: 800, noKey: false } }],
        ["GET /api/market/history/", { listingId: "XNAS:MSFT", currency: "USD", bars: histBars, source: "yahoo", fetchedAt: null, stale: false, reason: null, retryAfterSeconds: null }],
        ["GET /api/listings/resolve/", []],
        ["GET /api/portfolio", [{ ...PORTFOLIO[0], startingCapital: "10000", benchmarkSymbol: "SPY", version: 1 }]],
      ]);

      render(<Holdings {...props()} />);
      await screen.findByText("Holdings (2)");

      // Switch NAV range to 1W and ensure NAV export still outputs the full history from 2026-12-01.
      await userEvent.click(screen.getByRole("button", { name: "1W" }));
      await userEvent.click(screen.getByRole("button", { name: "Export Holdings CSV" }));
      await userEvent.click(screen.getByRole("button", { name: "Export NAV CSV" }));
      await userEvent.click(screen.getByRole("button", { name: "Export Trades CSV" }));

      await waitFor(() => expect(captured).toHaveLength(3));
      // eslint-disable-next-line no-control-regex
      const asciiRe = /^[\x00-\x7F]*$/;

      const holdingsFile = captured.find((f) => f.filename === "port-holdings.csv")!;
      expect(holdingsFile).toBeTruthy();
      expect(asciiRe.test(holdingsFile.text)).toBe(true);
      expect(holdingsFile.text).toContain("FX to GBP");
      expect(holdingsFile.text).toContain("GBP Free Cash");
      expect(holdingsFile.text).toContain("Short Proceeds (GBP, segregated)");

      const navFile = captured.find((f) => f.filename === "port-nav-history.csv")!;
      expect(navFile).toBeTruthy();
      expect(asciiRe.test(navFile.text)).toBe(true);
      expect(navFile.text).toContain("2026-12-01");
      expect(navFile.text).toContain("2026-12-10");

      const tradesFile = captured.find((f) => f.filename === "port-trades.csv")!;
      expect(tradesFile).toBeTruthy();
      expect(asciiRe.test(tradesFile.text)).toBe(true);
      expect(tradesFile.text).toContain("FX to GBP");
      expect(tradesFile.text).toContain("TSLA");
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      HTMLAnchorElement.prototype.click = origClick;
    }
  });

  it("renders Export CSV on PORT TRADES and downloads clean ASCII CSV", async () => {
    const captured: { filename: string; text: string }[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const origClick = HTMLAnchorElement.prototype.click;
    const blobs = new Map<string, Blob>();
    URL.createObjectURL = vi.fn((blob: Blob) => {
      const id = `blob:trades-${blobs.size}`;
      blobs.set(id, blob);
      return id;
    });
    URL.revokeObjectURL = vi.fn();
    HTMLAnchorElement.prototype.click = vi.fn(function (this: HTMLAnchorElement) {
      const blob = blobs.get(this.href);
      if (blob) {
        void blob.text().then((text) => captured.push({ filename: this.download, text }));
      }
    });

    try {
      mockFetch([
        ["GET /api/portfolio/p1/trades", [trade({ tradeId: "t2", symbol: "VOD", currency: "GBP", fxRate: null }), trade({})]],
        ["GET /api/portfolio", PORTFOLIO],
      ]);
      render(<Trades {...props()} />);
      await screen.findByText("VOD");
      await userEvent.click(screen.getByRole("button", { name: "Export CSV" }));
      await waitFor(() => expect(captured).toHaveLength(1));
      expect(captured[0]?.filename).toBe("port-trades.csv");
      // eslint-disable-next-line no-control-regex
      expect(/^[\x00-\x7F]*$/.test(captured[0]?.text ?? "")).toBe(true);
      expect(captured[0]?.text).toContain("FX to GBP");
      expect(captured[0]?.text).toContain("VOD");
      expect(captured[0]?.text).toContain("MSFT");
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      HTMLAnchorElement.prototype.click = origClick;
    }
  });
});
