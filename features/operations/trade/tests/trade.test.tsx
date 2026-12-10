import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { todayUk } from "@shared/format";
import { conflict, mockFetch, PORTFOLIO, signIn } from "@shared/testing/mockFetch";
import { parseDecimal } from "@shared/decimal";
import manifest from "../manifest";
import Book from "../pages/Book";
import Blotter from "../pages/Blotter";
import { crossingWarning, signedQty } from "../tradeMath";

const msft = { securityId: "s1", symbol: "MSFT", exchange: "XNAS", name: "Microsoft", assetClass: "equity", currency: "USD", active: true };
const position = (o: Record<string, string> = {}) => ({
  securityId: "s1", symbol: "MSFT", exchange: "XNAS", name: "Microsoft", assetClass: "equity", currency: "USD",
  quantity: "100", avgCost: "400", realisedPnl: "0", updatedAt: "2026-12-10T10:00:00Z", ...o,
});
const trade = (o: Record<string, unknown> = {}) => ({
  tradeId: "t1", securityId: "s1", symbol: "MSFT", exchange: "XNAS", name: "Microsoft", currency: "USD", side: "buy",
  quantity: "100", price: "400", fees: "1", tradeDate: "2026-12-09", settleDate: "2026-12-11", status: "booked",
  supersedes: null, note: null, createdBy: "AB", createdAt: "2026-12-09T14:05:12Z", version: 4, ...o,
});
const props = (over: { ticker?: string | null; options?: Record<string, string> } = {}) => ({
  ticker: over.ticker ?? null,
  subpage: "",
  options: over.options ?? {},
});

beforeEach(() => signIn("trade"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TRADE manifest and maths", () => {
  it("declares the brief", () => {
    expect(manifest.command).toBe("TRADE");
    expect(manifest.aliases).toEqual(["BOOK"]);
    expect(manifest.group).toBe("operations");
    expect(Object.keys(manifest.subpages)).toEqual(["", "BLOTTER"]);
    expect(manifest.options).toEqual({ date: "string" });
    expect(manifest.writes).toEqual(["trades", "positions"]);
  });

  it("warns when a trade goes through zero", () => {
    expect(crossingWarning("100", "sell", "150")).toBe("This will go short 50.");
    expect(crossingWarning("100", "short", "150")).toBe("This will go short 50.");
    expect(crossingWarning("-20", "cover", "50")).toBe("This will go long 30.");
    expect(crossingWarning("100", "sell", "100")).toBeNull();
    expect(crossingWarning("100", "sell", "40")).toBeNull();
    expect(crossingWarning("-20", "short", "5")).toBeNull();
    expect(crossingWarning("0", "short", "5")).toBeNull();
    expect(crossingWarning("0", "buy", "5")).toBeNull();
    expect(crossingWarning("0", "sell", "5")).toBe("Nothing is held, so this will go short 5.");
    // amending: the old buy of 100 stops counting first
    expect(crossingWarning("100", "buy", "10", signedQty("buy", "100"))).toBeNull();
    expect(parseDecimal("1").units).toBe(1n);
  });
});

const bookRoutes = (extra: Parameters<typeof mockFetch>[0] = []): Parameters<typeof mockFetch>[0] => [
  ...extra,
  ["GET /api/portfolio/p1/positions", [position()]],
  ["GET /api/portfolio/p1/trades", []],
  ["GET /api/securities/resolve/MSFT", [msft]],
  ["GET /api/portfolio", PORTFOLIO],
];

describe("TRADE book page", () => {
  it("presets the security from the ticker and books on Enter, then shows the confirmation", async () => {
    const { calls } = mockFetch(
      bookRoutes([
        [
          "POST /api/portfolio/p1/trades",
          () => ({ status: 201, body: { trade: trade({ side: "buy", quantity: "50", price: "412.35" }), position: position({ quantity: "150", avgCost: "404.2" }) } }),
        ],
      ]),
    );
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Security") as HTMLInputElement).value).toBe("MSFT XNAS Microsoft"));
    expect((screen.getByLabelText("Trade date") as HTMLInputElement).value).toBe(todayUk());
    expect(screen.getByText(/auto, T\+2/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText("Quantity"), "50");
    await userEvent.type(screen.getByLabelText("Price"), "412.350{Enter}");
    await screen.findByText(/Booked buy 50 MSFT at 412.35 USD/);
    expect(screen.getByText(/Position 150 at 404.20/)).toBeTruthy();
    const post = calls.find((c) => c.method === "POST");
    expect(post?.path).toBe("/api/portfolio/p1/trades");
    expect(post?.body).toEqual({ securityId: "s1", side: "buy", quantity: "50", price: "412.350", tradeDate: todayUk() });
    // the form is ready for the next trade and today's trades reloaded
    expect((screen.getByLabelText("Quantity") as HTMLInputElement).value).toBe("");
    expect(calls.filter((c) => c.path.startsWith("/api/portfolio/p1/trades?date=")).length).toBe(2);
  });

  it("asks before taking a long through zero, and books on the second Enter", async () => {
    const { calls } = mockFetch(
      bookRoutes([["POST /api/portfolio/p1/trades", () => ({ status: 201, body: { trade: trade({ side: "sell", quantity: "150" }), position: position({ quantity: "-50" }) } })]]),
    );
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Security") as HTMLInputElement).value).toContain("MSFT"));
    await userEvent.selectOptions(screen.getByLabelText("Side"), "sell");
    await userEvent.type(screen.getByLabelText("Quantity"), "150");
    await userEvent.type(screen.getByLabelText("Price"), "410{Enter}");
    await screen.findByText(/This will go short 50\. Book it\?/);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.type(screen.getByLabelText("Note"), "x"); // editing withdraws the confirmation
    await userEvent.keyboard("{Enter}");
    await screen.findByText(/This will go short 50\. Book it\?/);
    await userEvent.keyboard("{Enter}");
    await screen.findByText(/Booked sell 150 MSFT/);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("finds a security by searching", async () => {
    mockFetch(bookRoutes([["GET /api/securities/search", [msft]]]));
    render(<Book {...props()} />);
    await screen.findByText("No trades on", { exact: false });
    await userEvent.type(screen.getByLabelText("Security"), "MS");
    await userEvent.click(await screen.findByRole("option", { name: /MSFT/ }));
    expect((screen.getByLabelText("Security") as HTMLInputElement).value).toBe("MSFT XNAS Microsoft");
  });

  it("checks the form before sending", async () => {
    const { calls } = mockFetch(bookRoutes());
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Security") as HTMLInputElement).value).toContain("MSFT"));
    await userEvent.type(screen.getByLabelText("Price"), "10{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("Enter a quantity above zero.");
    await userEvent.type(screen.getByLabelText("Quantity"), "5");
    fireEvent.change(screen.getByLabelText("Trade date"), { target: { value: "2099-01-01" } });
    fireEvent.submit(screen.getByRole("form", { name: "New trade" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Trade date cannot be in the future."));
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("shows a server refusal and keeps the input", async () => {
    mockFetch(bookRoutes([["POST /api/portfolio/p1/trades", () => ({ status: 400, body: { error: { code: "bad_request", message: "That security is inactive and cannot be traded." } } })]]));
    render(<Book {...props({ ticker: "MSFT" })} />);
    await waitFor(() => expect((screen.getByLabelText("Security") as HTMLInputElement).value).toContain("MSFT"));
    await userEvent.type(screen.getByLabelText("Quantity"), "5");
    await userEvent.type(screen.getByLabelText("Price"), "10{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("That security is inactive and cannot be traded.");
    expect((screen.getByLabelText("Quantity") as HTMLInputElement).value).toBe("5");
  });

  it("lists today's trades, or the date= option's, with muted non-booked rows", async () => {
    const { calls } = mockFetch(
      bookRoutes([["GET /api/portfolio/p1/trades?date=2026-12-10", [trade({ status: "booked" }), trade({ tradeId: "t2", status: "cancelled" })]]]),
    );
    render(<Book {...props({ options: { date: "2026-12-10" } })} />);
    await screen.findByText("cancelled");
    expect(screen.getByText("cancelled").closest("tr")?.className).toContain("muted");
    expect(screen.getByText("booked").closest("tr")?.className).not.toContain("muted");
    expect(screen.getAllByText("14:05 UK")).toHaveLength(2);
    expect(screen.getByText(/rades, 10 Dec 2026/)).toBeTruthy();
    expect(calls.some((c) => c.path === "/api/portfolio/p1/trades?date=2026-12-10&limit=200")).toBe(true);
  });

  it("shows view users the no-permission line and no form", async () => {
    signIn("view");
    mockFetch(bookRoutes());
    render(<Book {...props()} />);
    await screen.findByText("Your role cannot do this. Needs trade.");
    expect(screen.queryByRole("button", { name: "Book" })).toBeNull();
    expect(screen.queryByLabelText("Quantity")).toBeNull();
    await screen.findByText(/No trades on/);
  });
});

describe("TRADE blotter", () => {
  const rows = [trade(), trade({ tradeId: "t2", status: "cancelled", version: 2 }), trade({ tradeId: "t3", status: "amended", version: 2 })];
  const routes = (extra: Parameters<typeof mockFetch>[0] = []): Parameters<typeof mockFetch>[0] => [
    ...extra,
    ["GET /api/portfolio/p1/positions", [position()]],
    ["GET /api/portfolio/p1/trades", rows],
    ["GET /api/securities/resolve/MSFT", [msft]],
    ["GET /api/portfolio", PORTFOLIO],
  ];

  it("shows amend and cancel on booked trades only, with statuses muted", async () => {
    mockFetch(routes());
    render(<Blotter {...props()} />);
    const table = await screen.findByRole("table", { name: "Blotter" });
    expect(screen.getAllByRole("button", { name: "Amend" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    expect(within(table).getByText("amended").closest("tr")?.className).toContain("muted");
  });

  it("filters by date, ticker and status through the API", async () => {
    const { calls } = mockFetch(routes());
    render(<Blotter {...props({ ticker: "MSFT", options: { date: "2026-12-10" } })} />);
    await waitFor(() =>
      expect(calls.some((c) => c.path === "/api/portfolio/p1/trades?limit=200&date=2026-12-10&securityId=s1")).toBe(true),
    );
    await userEvent.selectOptions(screen.getByLabelText("Status"), "cancelled");
    await waitFor(() => expect(calls.some((c) => c.path.endsWith("&status=cancelled"))).toBe(true));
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
    expect((within(form).getByLabelText("Quantity") as HTMLInputElement).value).toBe("100");
    expect((within(form).getByLabelText("Price") as HTMLInputElement).value).toBe("400");
    expect((within(form).getByLabelText("Fees") as HTMLInputElement).value).toBe("1");
    const qty = within(form).getByLabelText("Quantity");
    await userEvent.clear(qty);
    await userEvent.type(qty, "120{Enter}");
    await screen.findByText(/Amended to buy 120 MSFT/);
    const post = calls.find((c) => c.method === "POST");
    expect(post?.body).toMatchObject({ securityId: "s1", quantity: "120", price: "400", fees: "1", tradeDate: "2026-12-09", settleDate: "2026-12-11", version: 4 });
    expect(screen.queryByRole("form", { name: "Amend trade" })).toBeNull();
  });

  it("amend conflict shows the standard line and keeps the input", async () => {
    mockFetch(routes([["POST /api/portfolio/p1/trades/t1/amend", () => conflict("Stale")]]));
    render(<Blotter {...props()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Amend" }));
    const qty = screen.getByLabelText("Quantity");
    await userEvent.clear(qty);
    await userEvent.type(qty, "7{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("Someone else changed this. Refresh to see their version");
    expect((screen.getByLabelText("Quantity") as HTMLInputElement).value).toBe("7");
  });

  it("cancels after an inline confirmation", async () => {
    const { calls } = mockFetch(
      routes([["POST /api/portfolio/p1/trades/t1/cancel", () => ({ body: { trade: trade({ status: "cancelled" }), position: position({ quantity: "0" }) } })]]),
    );
    render(<Blotter {...props()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "No" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes, cancel" }));
    await screen.findByText(/Cancelled buy 100 MSFT/);
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ version: 4 });
  });

  it("cancel conflict shows the standard line", async () => {
    mockFetch(routes([["POST /api/portfolio/p1/trades/t1/cancel", () => conflict("Stale")]]));
    render(<Blotter {...props()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes, cancel" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Someone else changed this. Refresh to see their version");
  });

  it("gives view users the table without amend or cancel", async () => {
    signIn("view");
    mockFetch(routes());
    render(<Blotter {...props()} />);
    await screen.findByRole("table", { name: "Blotter" });
    expect(screen.queryByRole("button", { name: "Amend" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByText("Your role cannot do this. Needs trade.")).toBeTruthy();
  });

  it("shows the empty line and an error with Retry", async () => {
    mockFetch([["GET /api/portfolio/p1/trades", []], ["GET /api/portfolio", PORTFOLIO]]);
    render(<Blotter {...props()} />);
    await screen.findByText(/No trades match/);
    cleanup();
    mockFetch([["GET /api/portfolio/p1/trades", () => ({ status: 500, body: { error: { code: "internal", message: "Boom" } } })], ["GET /api/portfolio", PORTFOLIO]]);
    render(<Blotter {...props()} />);
    await screen.findByText("Could not load trades.");
  });
});
