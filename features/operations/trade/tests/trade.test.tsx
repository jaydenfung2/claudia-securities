import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { todayUk } from "@shared/format";
import { conflict, mockFetch, PORTFOLIO, signIn } from "@shared/testing/mockFetch";
import { parseDecimal } from "@shared/decimal";
import manifest from "../manifest";
import Book from "../pages/Book";
import Blotter from "../pages/Blotter";
import Cancelled from "../pages/Cancelled";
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
    expect(Object.keys(manifest.subpages)).toEqual(["", "SIGN", "FX", "BLOTTER", "CANCELLED"]);
    expect(manifest.examples).toContain("TRADE SIGN");
    expect(manifest.examples).toContain("TRADE CANCELLED");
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
  it("autofills live quote and FX, syncs sizing inputs, requires confirm step, and submits as proposed", async () => {
    const { calls } = mockFetch(
      bookRoutes([
        [
          "POST /api/portfolio/p1/trades",
          () => ({
            status: 201,
            body: {
              trade: trade({ side: "buy", quantity: "1", price: "400", status: "proposed", approvedBy: null, version: 1 }),
              position: position({ quantity: "100", avgCost: "400" }),
            },
          }),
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
    await userEvent.click(screen.getByRole("button", { name: "Review trade" }));
    const confirmRegion = await screen.findByRole("region", { name: "Confirm trade" });
    expect(within(confirmRegion).getByText(/Manual PM sign-off is required/)).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(within(confirmRegion).getByRole("button", { name: "Confirm & Submit" }));
    await screen.findByText(/Proposed buy 1 MSFT at 400.00 USD.*Pending PM sign-off\./);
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

  it("does not submit on Enter inside Quantity or Note", async () => {
    const { calls } = mockFetch(bookRoutes());
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Price (USD)") as HTMLInputElement).value).toBe("400"));
    const qty = screen.getByLabelText("Quantity");
    await userEvent.type(qty, "5{Enter}");
    const note = screen.getByLabelText("Note");
    await userEvent.type(note, "Check later{Enter}");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    expect(screen.queryByRole("region", { name: "Confirm trade" })).toBeNull();
  });

  it("preserves entered values when returning via Back to edit from confirm screen", async () => {
    mockFetch(bookRoutes());
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Price (USD)") as HTMLInputElement).value).toBe("400"));
    await userEvent.type(screen.getByLabelText("Quantity"), "12");
    await userEvent.type(screen.getByLabelText("Note"), "Keep this note");
    await userEvent.click(screen.getByRole("button", { name: "Review trade" }));
    await screen.findByRole("region", { name: "Confirm trade" });
    await userEvent.click(screen.getByRole("button", { name: "Back to edit" }));
    expect((screen.getByLabelText("Quantity") as HTMLInputElement).value).toBe("12");
    expect((screen.getByLabelText("Note") as HTMLInputElement).value).toBe("Keep this note");
  });

  it("highlights Sell, updates direction banner, and supports quick sell sizing", async () => {
    mockFetch(bookRoutes());
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Price (USD)") as HTMLInputElement).value).toBe("400"));
    const sellBtn = screen.getByRole("button", { name: "Sell" });
    await userEvent.click(sellBtn);
    expect(sellBtn.getAttribute("aria-pressed")).toBe("true");
    expect(sellBtn.className).toContain("tf-side--sell-on");
    expect(screen.getByTestId("trade-side-banner").textContent).toContain("Selling");
    expect(screen.getByTestId("trade-side-banner").textContent).toContain("MSFT");

    await userEvent.click(screen.getByRole("button", { name: "50%" }));
    expect((screen.getByLabelText("Quantity") as HTMLInputElement).value).toBe("50");
    await userEvent.click(screen.getByRole("button", { name: "Close all" }));
    expect((screen.getByLabelText("Quantity") as HTMLInputElement).value).toBe("100");
  });

  it("warns on confirm screen before taking a long through zero", async () => {
    const { calls } = mockFetch(
      bookRoutes([
        [
          "POST /api/portfolio/p1/trades",
          () => ({
            status: 201,
            body: { trade: trade({ side: "sell", quantity: "150", status: "proposed", approvedBy: null }), position: position({ quantity: "100" }) },
          }),
        ],
      ]),
    );
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Price (USD)") as HTMLInputElement).value).toBe("400"));
    await userEvent.click(screen.getByRole("button", { name: "Sell" }));
    await userEvent.type(screen.getByLabelText("Quantity"), "150");
    await userEvent.click(screen.getByRole("button", { name: "Review trade" }));
    await screen.findByText(/This will go short 50\./);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Confirm & Submit" }));
    await screen.findByText(/Proposed sell 150 MSFT/);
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
      [
        "POST /api/portfolio/p1/trades",
        () => ({ status: 201, body: { trade: trade({ quantity: "1", status: "proposed", approvedBy: null }), position: position() } }),
      ],
    ]);
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Price (USD)") as HTMLInputElement).value).toBe("400"));
    await userEvent.click(await screen.findByRole("button", { name: /Use USD balance/i }));
    await userEvent.type(screen.getByLabelText("Quantity"), "1");
    await userEvent.click(screen.getByRole("button", { name: "Review trade" }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirm & Submit" }));
    await screen.findByText(/Proposed buy 1 MSFT/);
    const post = calls.find((c) => c.method === "POST");
    expect(post?.body).toMatchObject({ settlementCurrency: "USD" });
  });

  it("refreshes a manually edited price and blocks an unfunded purchase until top-up is selected", async () => {
    const { calls } = mockFetch(bookRoutes([
      [
        "POST /api/portfolio/p1/trades",
        () => ({ status: 201, body: { trade: trade({ status: "proposed", approvedBy: null }), position: position() } }),
      ],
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
    await userEvent.click(screen.getByRole("button", { name: "Review trade" }));
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: /Use USD .*auto top-up/ }));
    await userEvent.click(screen.getByRole("button", { name: "Review trade" }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirm & Submit" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ settlementCurrency: "USD", fxPolicy: "topup" }));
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

  it("checks the form before entering confirm screen", async () => {
    const { calls } = mockFetch(bookRoutes());
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Price (USD)") as HTMLInputElement).value).toBe("400"));
    await userEvent.click(screen.getByRole("button", { name: "Review trade" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Enter a quantity above zero.");
    await userEvent.type(screen.getByLabelText("Quantity"), "5");
    fireEvent.change(screen.getByLabelText("Trade date"), { target: { value: "2099-01-01" } });
    await userEvent.click(screen.getByRole("button", { name: "Review trade" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Trade date cannot be in the future."));
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("shows Cancel on today's booked trades for PM and cancels after inline confirmation", async () => {
    const bookedToday = trade({ tradeId: "t_today", tradeDate: todayUk(), status: "booked", version: 2 });
    const { calls } = mockFetch([
      ["GET /api/portfolio/p1/positions", [position()]],
      ["GET /api/portfolio/p1/trades?status=proposed&limit=200", []],
      ["GET /api/portfolio/p1/trades", [bookedToday]],
      ["GET /api/securities/resolve/MSFT", [msft]],
      ["GET /api/market/quotes", quoteResp("400", "0.8")],
      ["GET /api/risk/limits", { limits: [] }],
      ["GET /api/portfolio", PORTFOLIO],
      [
        "POST /api/portfolio/p1/trades/t_today/cancel",
        () => ({ body: { trade: trade({ tradeId: "t_today", status: "cancelled" }), position: position({ quantity: "0" }) } }),
      ],
    ]);
    render(<Book {...props()} />);
    const cancelBtn = await screen.findByRole("button", { name: "Cancel" });
    await userEvent.click(cancelBtn);
    await userEvent.click(screen.getByRole("button", { name: "Yes, cancel" }));
    await screen.findByText(/Cancelled buy 100 MSFT/);
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ version: 2 });
  });

  it("shows view users the no-permission line and no form", async () => {
    signIn("view");
    mockFetch(bookRoutes());
    render(<Book {...props()} />);
    await screen.findByText("Your role cannot do this. Needs trade.");
    expect(screen.queryByRole("button", { name: "Review trade" })).toBeNull();
  });
});

describe("TRADE FX page", () => {
  it("promotes CASH:USD and submits an FX conversion proposal after confirm step", async () => {
    const { calls } = mockFetch([
      ["GET /api/portfolio", PORTFOLIO],
      ["GET /api/portfolio/p1/positions", []],
      ["GET /api/market/quotes", { base: "GBP", quotes: {}, missing: {}, fx: { USD: { rate: "0.78", asOf: new Date().toISOString(), source: "yahoo", stale: false } }, budget: { usedToday: 0, dailyLimit: 800, noKey: false } }],
      ["POST /api/securities/promote", () => ({ status: 201, body: { securityId: "sec_cash_usd", symbol: "USD", exchange: "CASH", name: "USD Cash", assetClass: "cash", currency: "GBP", active: true, version: 1 } })],
      ["POST /api/portfolio/p1/trades", () => ({ status: 201, body: { trade: trade({ securityId: "sec_cash_usd", symbol: "USD", exchange: "CASH", quantity: "1000", price: "0.78", status: "proposed", approvedBy: null }), position: position({ securityId: "sec_cash_usd", symbol: "USD", exchange: "CASH", quantity: "0", avgCost: "0" }) } })],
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
    await userEvent.click(screen.getByRole("button", { name: "Review FX trade" }));
    await screen.findByRole("region", { name: "Confirm FX trade" });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Confirm & Submit" }));
    await screen.findByText(/Proposed buy 1000 CASH:USD.*Pending PM sign-off\./);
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

  it("shows Amend/Cancel for PM on booked trades and Approve/Reject/Cancel on proposed trades", async () => {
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
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(2);
  });

  it("shows Review trade -> Confirm & Submit for trade role", async () => {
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
    await userEvent.click(screen.getByRole("button", { name: "Review trade" }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirm & Submit" }));
    await screen.findByText(/Pending PM sign-off/);
  });

  it("amends: opens the form prefilled, reviews, and posts the trade's version", async () => {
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
    await userEvent.click(within(form).getByRole("button", { name: "Review amend" }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirm & Amend" }));
    await screen.findByText(/Amended to buy 120 MSFT/);
    const post = calls.find((c) => c.method === "POST");
    expect(post?.body).toMatchObject({ securityId: "s1", quantity: "120", price: "400", fees: "1", version: 4 });
  });

  it("amend conflict shows the standard line", async () => {
    mockFetch(routes([["POST /api/portfolio/p1/trades/t1/amend", () => conflict("Stale")]]));
    render(<Blotter {...props()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Amend" }));
    await userEvent.click(within(screen.getByRole("form", { name: "Amend trade" })).getByRole("button", { name: "Review amend" }));
    await userEvent.click(await screen.findByRole("button", { name: "Confirm & Amend" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Someone else changed this. Refresh to see their version");
  });

  it("hides cancelled trades from Blotter, omits cancelled from Status filter, and opens detail modal on row click without firing on action buttons", async () => {
    const detailed = trade({
      tradeId: "t_detail",
      status: "booked",
      note: "Momentum breakout",
      fxRate: "0.8",
      settlementCurrency: "USD",
    });
    const cancelledRow = trade({
      tradeId: "t_cancel_hidden",
      symbol: "OLDX",
      status: "cancelled",
      version: 2,
    });
    mockFetch([
      ["GET /api/portfolio/p1/positions", [position()]],
      ["GET /api/portfolio/p1/trades?limit=200", [detailed, cancelledRow]],
      ["GET /api/portfolio/p1/trades?status=proposed&limit=200", []],
      ["GET /api/securities/resolve/MSFT", [msft]],
      ["GET /api/risk/limits", { limits: [] }],
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    render(<Blotter {...props()} />);
    const table = await screen.findByRole("table", { name: "Blotter" });
    expect(within(table).getByText("MSFT")).toBeTruthy();
    expect(within(table).queryByText("OLDX")).toBeNull();
    expect(within(table).queryByText("cancelled")).toBeNull();

    const statusSelect = screen.getByLabelText("Status") as HTMLSelectElement;
    const optionValues = Array.from(statusSelect.options).map((o) => o.value);
    expect(optionValues).not.toContain("cancelled");

    // Clicking Amend must NOT open the detail modal.
    await userEvent.click(within(table).getByRole("button", { name: "Amend" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // Clicking a row cell opens the Trade Detail modal.
    await userEvent.click(within(table).getByText("MSFT"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("t_detail")).toBeTruthy();
    expect(within(dialog).getByText("Microsoft")).toBeTruthy();
    expect(within(dialog).getByText("Momentum breakout")).toBeTruthy();
    expect(within(dialog).getByText("£32,000.00")).toBeTruthy();
    expect(within(dialog).getByText("v4")).toBeTruthy();

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renders TRADE CANCELLED with only cancelled trades, detail modal, and cancelled-trades CSV export", async () => {
    const captured: { filename: string; text: string }[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const origClick = HTMLAnchorElement.prototype.click;
    const blobs = new Map<string, Blob>();
    URL.createObjectURL = vi.fn((blob: Blob) => {
      const id = `blob:cancel-${blobs.size}`;
      blobs.set(id, blob);
      return id;
    });
    URL.revokeObjectURL = vi.fn();
    HTMLAnchorElement.prototype.click = vi.fn(function (this: HTMLAnchorElement) {
      const blob = blobs.get(this.href);
      if (blob) void blob.text().then((text) => captured.push({ filename: this.download, text }));
    });
    try {
      const cancelledRow = trade({ tradeId: "t_c1", symbol: "CNCL", status: "cancelled", note: "Entered in error" });
      const activeRow = trade({ tradeId: "t_live", symbol: "LIVE", status: "booked" });
      mockFetch([
        ["GET /api/portfolio/p1/trades?status=cancelled&limit=200", [cancelledRow, activeRow]],
        ["GET /api/portfolio", PORTFOLIO],
      ]);
      render(<Cancelled {...props()} />);
      const table = await screen.findByRole("table", { name: "Cancelled trades" });
      expect(within(table).getByText("CNCL")).toBeTruthy();
      expect(within(table).queryByText("LIVE")).toBeNull();

      await userEvent.click(within(table).getByText("CNCL"));
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText("t_c1")).toBeTruthy();
      expect(within(dialog).getByText("Entered in error")).toBeTruthy();
      await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));

      await userEvent.click(screen.getByRole("button", { name: "Export CSV" }));
      await waitFor(() => expect(captured).toHaveLength(1));
      expect(captured[0]?.filename).toBe("cancelled-trades.csv");
      expect(captured[0]?.text).toContain("CNCL");
      expect(captured[0]?.text).not.toContain("LIVE");
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      HTMLAnchorElement.prototype.click = origClick;
    }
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
