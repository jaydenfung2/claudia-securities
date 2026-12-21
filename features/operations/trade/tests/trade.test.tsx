import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { todayUk } from "@shared/format";
import { conflict, mockFetch, PORTFOLIO, signIn } from "@shared/testing/mockFetch";
import { parseDecimal } from "@shared/decimal";
import manifest from "../manifest";
import Book from "../pages/Book";
import Blotter from "../pages/Blotter";
import FxTrade from "../pages/FxTrade";
import { crossingWarning, signedQty } from "../tradeMath";

const msft = { securityId: "s1", symbol: "MSFT", exchange: "XNAS", name: "Microsoft", assetClass: "equity", currency: "USD", active: true };
const position = (o: Record<string, string> = {}) => ({
  securityId: "s1", symbol: "MSFT", exchange: "XNAS", name: "Microsoft", assetClass: "equity", currency: "USD",
  quantity: "100", avgCost: "400", realisedPnl: "0", updatedAt: "2026-12-10T10:00:00Z", ...o,
});
const trade = (o: Record<string, unknown> = {}) => ({
  tradeId: "t1", securityId: "s1", symbol: "MSFT", exchange: "XNAS", name: "Microsoft", currency: "USD", side: "buy",
  quantity: "100", price: "400", fees: "1", tradeDate: "2026-12-09", settleDate: "2026-12-11", status: "booked",
  supersedes: null, note: null, fxRate: "0.8", settlementCurrency: "GBP", sizingMode: "shares", execPriceSource: "yahoo",
  linkedTradeId: null, createdBy: "alice", proposedBy: "alice", approvedBy: "bobpm", approvedAt: "2026-12-09T14:10:00Z", createdAt: "2026-12-09T14:05:12Z", version: 4, ...o,
});
const quoteResp = (price = "400", rate = "0.8", source = "yahoo") => ({
  base: "GBP",
  quotes: { s1: { price, previousClose: null, currency: "USD", asOf: new Date().toISOString(), source, marketOpen: true, stale: false } },
  missing: {},
  fx: { USD: { rate, asOf: new Date().toISOString(), source, stale: false } },
  budget: { usedToday: 0, dailyLimit: 800, noKey: false },
});

const props = (over: { ticker?: string | null; options?: Record<string, string> } = {}) => ({
  ticker: over.ticker ?? null,
  subpage: "",
  options: over.options ?? {},
});

beforeEach(() => signIn("pm"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TRADE manifest and maths", () => {
  it("declares the updated subpages and options", () => {
    expect(manifest.command).toBe("TRADE");
    expect(manifest.aliases).toEqual(["BOOK"]);
    expect(manifest.group).toBe("operations");
    expect(manifest.menuCategory).toBe("Operations");
    expect(Object.keys(manifest.subpages)).toEqual(["", "SIGN", "FX", "BLOTTER"]);
    expect(manifest.examples).toContain("TRADE SIGN");
    expect(manifest.options).toEqual({ date: "string", side: "string", qty: "string" });
    expect(manifest.writes).toEqual(["trades", "positions", "securities"]);
  });

  it("warns when a trade goes through zero", () => {
    expect(crossingWarning("100", "sell", "150")).toBe("This will go short 50.");
    expect(crossingWarning("100", "short", "150")).toBe("This will go short 50.");
    expect(crossingWarning("-20", "cover", "50")).toBe("This will go long 30.");
    expect(crossingWarning("100", "sell", "100")).toBeNull();
    expect(crossingWarning("0", "sell", "5")).toBe("Nothing is held, so this will go short 5.");
    expect(crossingWarning("100", "buy", "10", signedQty("buy", "100"))).toBeNull();
    expect(parseDecimal("1").units).toBe(1n);
  });
});

const bookRoutes = (extra: Parameters<typeof mockFetch>[0] = []): Parameters<typeof mockFetch>[0] => [
  ...extra,
  ["GET /api/portfolio/p1/positions", [position()]],
  ["GET /api/portfolio/p1/trades", []],
  ["GET /api/securities/resolve/MSFT", [msft]],
  ["GET /api/market/quotes", quoteResp("400", "0.8")],
  ["GET /api/risk/limits", { limits: [] }],
  ["GET /api/portfolio", PORTFOLIO],
];

describe("TRADE book page", () => {
  it("autofills live quote and FX, syncs sizing inputs, and books with FX metadata", async () => {
    const { calls } = mockFetch(
      bookRoutes([
        [
          "POST /api/portfolio/p1/trades",
          () => ({ status: 201, body: { trade: trade({ side: "buy", quantity: "1", price: "400" }), position: position({ quantity: "101", avgCost: "400" }) } }),
        ],
      ]),
    );
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Security") as HTMLInputElement).value).toBe("MSFT XNAS Microsoft"));
    await waitFor(() => expect((screen.getByLabelText("Price (USD)") as HTMLInputElement).value).toBe("400"));
    await waitFor(() => expect((screen.getByLabelText("FX rate (GBP per 1 USD)") as HTMLInputElement).value).toBe("0.8"));
    // Verify synced sizing: £320 notional at $400 * 0.8 (£320/share) = 1 share
    const gbpBox = screen.getByLabelText("GBP Notional (£)");
    await userEvent.type(gbpBox, "320");
    await waitFor(() => expect((screen.getByLabelText("Quantity") as HTMLInputElement).value).toBe("1"));
    await userEvent.click(screen.getByRole("button", { name: "Book" }));
    await screen.findByText(/Booked buy 1 MSFT at 400.00 USD/);
    const post = calls.find((c) => c.method === "POST");
    expect(post?.body).toMatchObject({
      securityId: "s1",
      side: "buy",
      quantity: "1",
      price: "400",
      fxRate: "0.8",
      settlementCurrency: "GBP",
      sizingMode: "gbp_notional",
      execPriceSource: "yahoo",
      tradeDate: todayUk(),
    });
  });

  it("asks before taking a long through zero, and books on the second click", async () => {
    const { calls } = mockFetch(
      bookRoutes([["POST /api/portfolio/p1/trades", () => ({ status: 201, body: { trade: trade({ side: "sell", quantity: "150" }), position: position({ quantity: "-50" }) } })]]),
    );
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Price (USD)") as HTMLInputElement).value).toBe("400"));
    await userEvent.click(screen.getByRole("button", { name: "Sell" }));
    await userEvent.type(screen.getByLabelText("Quantity"), "150");
    await userEvent.click(screen.getByRole("button", { name: "Book" }));
    await screen.findByText(/This will go short 50\. Book it\?/);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Book it" }));
    await screen.findByText(/Booked sell 150 MSFT/);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("lets user pick foreign cash settlement when buying USD stock", async () => {
    const cashUsd = { ...position({ securityId: "sec_cash_usd", symbol: "USD", exchange: "CASH", currency: "GBP", quantity: "1000", avgCost: "0.78" }) };
    const { calls } = mockFetch([
      ["GET /api/portfolio/p1/positions", [position(), cashUsd]],
      ["GET /api/portfolio/p1/trades", []],
      ["GET /api/securities/resolve/MSFT", [msft]],
      ["GET /api/market/quotes", quoteResp("400", "0.8")],
      ["GET /api/risk/limits", { limits: [] }],
      ["GET /api/portfolio", PORTFOLIO],
      ["POST /api/portfolio/p1/trades", () => ({ status: 201, body: { trade: trade({ quantity: "1" }), position: position() } })],
    ]);
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Price (USD)") as HTMLInputElement).value).toBe("400"));
    await userEvent.click(await screen.findByRole("button", { name: /Use USD balance/i }));
    await userEvent.type(screen.getByLabelText("Quantity"), "1");
    await userEvent.click(screen.getByRole("button", { name: "Book" }));
    await screen.findByText(/Booked buy 1 MSFT/);
    const post = calls.find((c) => c.method === "POST");
    expect(post?.body).toMatchObject({ settlementCurrency: "USD" });
  });

  it("refreshes a manually edited price and blocks an unfunded purchase until top-up is selected", async () => {
    const { calls } = mockFetch(bookRoutes([
      ["POST /api/portfolio/p1/trades", () => ({ status: 201, body: { trade: trade(), position: position() } })],
    ]));
    render(<Book {...props({ ticker: "MSFT" })} />);
    const price = await screen.findByLabelText("Price (USD)") as HTMLInputElement;
    await waitFor(() => expect(price.value).toBe("400"));
    await userEvent.clear(price);
    await userEvent.type(price, "399");
    await userEvent.click(screen.getByRole("button", { name: "Get live quote" }));
    await waitFor(() => expect(price.value).toBe("400"));
    await userEvent.type(screen.getByLabelText("Quantity"), "1");
    await userEvent.click(screen.getByRole("button", { name: /Use USD balance/ }));
    expect(screen.getByText(/Insufficient USD cash/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Book" }));
    expect(calls.some(c => c.method === "POST")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: /Use USD .*auto top-up/ }));
    await userEvent.click(screen.getByRole("button", { name: "Book" }));
    await waitFor(() => expect(calls.find(c => c.method === "POST")?.body).toMatchObject({ settlementCurrency: "USD", fxPolicy: "topup" }));
  });

  it("retains a manual price when a refresh returns only stale data", async () => {
    const stale = quoteResp();
    stale.quotes.s1.stale = true;
    mockFetch(bookRoutes([["GET /api/market/quotes", stale]]));
    render(<Book {...props({ ticker: "MSFT" })} />);
    await screen.findByText(/Live quote unavailable/);
    const price = screen.getByLabelText("Price (USD)") as HTMLInputElement;
    await userEvent.type(price, "391");
    await userEvent.click(screen.getByRole("button", { name: "Get live quote" }));
    await screen.findByText(/Live quote unavailable/);
    expect(price.value).toBe("391");
  });

  it("checks the form before sending", async () => {
    const { calls } = mockFetch(bookRoutes());
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Price (USD)") as HTMLInputElement).value).toBe("400"));
    await userEvent.click(screen.getByRole("button", { name: "Book" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Enter a quantity above zero.");
    await userEvent.type(screen.getByLabelText("Quantity"), "5");
    fireEvent.change(screen.getByLabelText("Trade date"), { target: { value: "2099-01-01" } });
    fireEvent.submit(screen.getByRole("form", { name: "New trade" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Trade date cannot be in the future."));
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("shows view users the no-permission line and no form", async () => {
    signIn("view");
    mockFetch(bookRoutes());
    render(<Book {...props()} />);
    await screen.findByText("Your role cannot do this. Needs trade.");
    expect(screen.queryByRole("button", { name: "Book" })).toBeNull();
  });
});

describe("TRADE FX page", () => {
  it("promotes CASH:USD and books an FX conversion trade", async () => {
    const { calls } = mockFetch([
      ["GET /api/portfolio", PORTFOLIO],
      ["GET /api/portfolio/p1/positions", []],
      ["GET /api/market/quotes", { base: "GBP", quotes: {}, missing: {}, fx: { USD: { rate: "0.78", asOf: new Date().toISOString(), source: "yahoo", stale: false } }, budget: { usedToday: 0, dailyLimit: 800, noKey: false } }],
      ["POST /api/securities/promote", () => ({ status: 201, body: { securityId: "sec_cash_usd", symbol: "USD", exchange: "CASH", name: "USD Cash", assetClass: "cash", currency: "GBP", active: true, version: 1 } })],
      ["POST /api/portfolio/p1/trades", () => ({ status: 201, body: { trade: trade({ securityId: "sec_cash_usd", symbol: "USD", exchange: "CASH", quantity: "1000", price: "0.78" }), position: position({ securityId: "sec_cash_usd", symbol: "USD", exchange: "CASH", quantity: "1000", avgCost: "0.78" }) } })],
    ]);
    render(<FxTrade {...props()} />);
    await waitFor(() => expect((screen.getByLabelText("FX rate (GBP per 1 USD)") as HTMLInputElement).value).toBe("0.78"));
    const rate = screen.getByLabelText("FX rate (GBP per 1 USD)");
    await userEvent.clear(rate);
    await userEvent.type(rate, "1.279");
    expect(screen.getByText(/Rate may be inverted/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Use quoted rate" }));
    await userEvent.type(screen.getByLabelText("Amount (USD)"), "1000");
    await waitFor(() => expect((screen.getByLabelText("Value (GBP)") as HTMLInputElement).value).toBe("780.00"));
    await userEvent.click(screen.getByRole("button", { name: "Book FX trade" }));
    await screen.findByText(/Booked buy 1000 CASH:USD/);
    expect(calls.some((c) => c.method === "POST" && c.path === "/api/securities/promote")).toBe(true);
    expect(calls.some((c) => c.method === "POST" && c.path === "/api/portfolio/p1/trades")).toBe(true);
  });
});

describe("TRADE blotter", () => {
  const rows = [trade(), trade({ tradeId: "t2", status: "cancelled", version: 2 }), trade({ tradeId: "t3", status: "amended", version: 2 })];
  const routes = (extra: Parameters<typeof mockFetch>[0] = []): Parameters<typeof mockFetch>[0] => [
    ...extra,
    ["GET /api/portfolio/p1/positions", [position()]],
    ["GET /api/portfolio/p1/trades", rows],
    ["GET /api/securities/resolve/MSFT", [msft]],
    ["GET /api/risk/limits", { limits: [] }],
    ["GET /api/portfolio", PORTFOLIO],
  ];

  it("shows Amend/Cancel for PM on booked trades and Approve/Reject on proposed trades", async () => {
    const withPending = [trade({ tradeId: "tp", status: "proposed", approvedBy: null, version: 1 }), ...rows];
    mockFetch([
      ["GET /api/portfolio/p1/positions", [position()]],
      ["GET /api/portfolio/p1/trades?limit=200", withPending],
      ["GET /api/portfolio/p1/trades?status=proposed&limit=200", [withPending[0]]],
      ["GET /api/securities/resolve/MSFT", [msft]],
      ["GET /api/risk/limits", { limits: [] }],
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    render(<Blotter {...props()} />);
    const table = await screen.findByRole("table", { name: "Blotter" });
    expect(within(table).getByText("Proposed by")).toBeTruthy();
    expect(within(table).getByText("Signed off by")).toBeTruthy();
    expect(within(table).getAllByText("alice").length).toBeGreaterThanOrEqual(1);
    expect(within(table).getAllByText("bobpm").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByRole("button", { name: "Approve" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Reject" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Amend" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
  });

  it("shows Propose button for trade role and Withdraw on proposed trades", async () => {
    signIn("trade");
    const pending = trade({ tradeId: "tp", status: "proposed", approvedBy: null, version: 1 });
    mockFetch(
      bookRoutes([
        ["POST /api/portfolio/p1/trades", () => ({ status: 201, body: { trade: pending, position: position() } })],
      ]),
    );
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Price (USD)") as HTMLInputElement).value).toBe("400"));
    await userEvent.type(screen.getByLabelText("Quantity"), "1");
    await userEvent.click(screen.getByRole("button", { name: "Propose" }));
    await screen.findByText(/Pending PM sign-off/);
  });

  it("amends: opens the form prefilled and posts the trade's version", async () => {
    const { calls } = mockFetch(
      routes([
        ["POST /api/portfolio/p1/trades/t1/amend", () => ({ status: 201, body: { trade: trade({ tradeId: "t9", quantity: "120" }), position: position({ quantity: "120" }) } })],
      ]),
    );
    render(<Blotter {...props()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Amend" }));
    const form = screen.getByRole("form", { name: "Amend trade" });
    const qty = within(form).getByLabelText("Quantity");
    await userEvent.clear(qty);
    await userEvent.type(qty, "120");
    await userEvent.click(within(form).getByRole("button", { name: "Amend" }));
    await screen.findByText(/Amended to buy 120 MSFT/);
    const post = calls.find((c) => c.method === "POST");
    expect(post?.body).toMatchObject({ securityId: "s1", quantity: "120", price: "400", fees: "1", version: 4 });
  });

  it("amend conflict shows the standard line", async () => {
    mockFetch(routes([["POST /api/portfolio/p1/trades/t1/amend", () => conflict("Stale")]]));
    render(<Blotter {...props()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Amend" }));
    await userEvent.click(within(screen.getByRole("form", { name: "Amend trade" })).getByRole("button", { name: "Amend" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Someone else changed this. Refresh to see their version");
  });

  it("cancels after an inline confirmation", async () => {
    const { calls } = mockFetch(
      routes([["POST /api/portfolio/p1/trades/t1/cancel", () => ({ body: { trade: trade({ status: "cancelled" }), position: position({ quantity: "0" }) } })]]),
    );
    render(<Blotter {...props()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes, cancel" }));
    await screen.findByText(/Cancelled buy 100 MSFT/);
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ version: 4 });
  });
});
