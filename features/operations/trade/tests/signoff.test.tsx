import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { conflict, mockFetch, signIn } from "@shared/testing/mockFetch";
import { OpenCommandContext } from "@shared/ui";
import manifest from "../manifest";
import Book from "../pages/Book";
import SignOff from "../pages/SignOff";
import { TradeGrid } from "../TradeGrid";
import type { Trade } from "@shared/api";

const PORTFOLIOS = [
  { portfolioId: "p1", name: "Main Fund", baseCurrency: "GBP", startingCapital: "100000" },
  { portfolioId: "p2", name: "Alpha Sleeve", baseCurrency: "GBP", startingCapital: "50000" },
];

const mkTrade = (over: Partial<Trade> = {}): Trade => ({
  tradeId: "t1",
  securityId: "s1",
  symbol: "MSFT",
  exchange: "XNAS",
  name: "Microsoft Corp",
  currency: "USD",
  side: "buy",
  quantity: "100",
  price: "405",
  fees: "5",
  tradeDate: "2026-12-19",
  settleDate: "2026-12-21",
  status: "proposed",
  supersedes: null,
  note: "Strong Azure growth catalyst heading into Q2 earnings release with margin expansion",
  fxRate: "0.8",
  settlementCurrency: "GBP",
  sizingMode: "pct_nav",
  execPriceSource: "yahoo",
  linkedTradeId: null,
  createdBy: "alex",
  proposedBy: "alex",
  approvedBy: null,
  approvedAt: null,
  rejectedBy: null,
  rejectedAt: null,
  rejectionReason: null,
  createdAt: "2026-12-19T14:05:12Z",
  version: 2,
  ...over,
});

const mkPos = (over: Record<string, string> = {}) => ({
  securityId: "s1",
  symbol: "MSFT",
  exchange: "XNAS",
  name: "Microsoft Corp",
  assetClass: "equity",
  currency: "USD",
  quantity: "50",
  avgCost: "390",
  realisedPnl: "0",
  updatedAt: "2026-12-19T10:00:00Z",
  ...over,
});

const props = { ticker: null, subpage: "SIGN", options: {} };

const setupRoutes = (opts: {
  p1Pending?: Trade[];
  p2Pending?: Trade[];
  p1Pos?: ReturnType<typeof mkPos>[];
  p1Trades?: Trade[];
  limits?: unknown[];
  quotes?: Record<string, unknown>;
  extra?: Parameters<typeof mockFetch>[0];
} = {}) =>
  mockFetch([
    ...(opts.extra ?? []),
    ["GET /api/portfolio/p1/trades?status=proposed&limit=200", opts.p1Pending ?? [mkTrade()]],
    ["GET /api/portfolio/p2/trades?status=proposed&limit=200", opts.p2Pending ?? []],
    ["GET /api/portfolio/p1/positions?all=1", opts.p1Pos ?? [mkPos()]],
    ["GET /api/portfolio/p2/positions?all=1", []],
    ["GET /api/portfolio/p1/trades?limit=200", opts.p1Trades ?? []],
    ["GET /api/portfolio/p2/trades?limit=200", []],
    [
      "GET /api/risk/limits",
      { limits: opts.limits ?? [{ name: "Max single name", metric: "max_weight_pct", threshold: 20, severity: "breach", active: true }] },
    ],
    [
      "GET /api/market/quotes",
      {
        base: "GBP",
        quotes: opts.quotes ?? {
          s1: { price: "400", previousClose: "398", currency: "USD", asOf: "2026-12-19T14:00:00Z", source: "yahoo", marketOpen: true, stale: true },
        },
        missing: {},
        fx: { USD: { rate: "0.8", asOf: "2026-12-19T14:00:00Z", source: "yahoo", stale: false } },
        budget: { usedToday: 1, dailyLimit: 800, noKey: false },
      },
    ],
    ["GET /api/portfolio", PORTFOLIOS],
  ]);

beforeEach(() => signIn("pm"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TRADE SIGN manifest", () => {
  it("registers SIGN subpage, menuCategory, and example", () => {
    expect(manifest.subpages.SIGN?.title).toBe("Sign-off");
    expect(manifest.menuCategory).toBe("Portfolio & Execution");
    expect(manifest.examples).toContain("TRADE SIGN");
  });
});

describe("TRADE SIGN page", () => {
  it("loads proposals across portfolios and renders inspector analytics, slippage, stale badge, and risk breaches", async () => {
    const t2 = mkTrade({
      tradeId: "t2",
      securityId: "s2",
      symbol: "AAPL",
      name: "Apple Inc",
      side: "sell",
      quantity: "80",
      price: "200",
      note: "Trimming into strength",
      proposedBy: "sam",
      createdBy: "sam",
      createdAt: "2026-12-19T14:10:00Z",
    });
    setupRoutes({
      p1Pending: [mkTrade()],
      p2Pending: [t2],
      p1Pos: [mkPos({ quantity: "50" })],
      quotes: {
        s1: { price: "400", previousClose: "398", currency: "USD", asOf: "2026-12-19T14:00:00Z", source: "yahoo", marketOpen: true, stale: true },
        s2: { price: "200", previousClose: "199", currency: "USD", asOf: "2026-12-19T14:00:00Z", source: "yahoo", marketOpen: true, stale: false },
      },
    });

    render(<SignOff {...props} />);
    const queue = await screen.findByRole("table", { name: "Pending sign-off queue" });
    expect(within(queue).getByText("Main Fund")).toBeTruthy();
    expect(within(queue).getByText("Alpha Sleeve")).toBeTruthy();
    expect(within(queue).getByText("STALE")).toBeTruthy();
    expect(within(queue).getByText("MSFT")).toBeTruthy();
    expect(within(queue).getByText("AAPL")).toBeTruthy();

    const insp = screen.getByLabelText("Sign-off inspector");
    expect(within(insp).getByText(/Strong Azure growth catalyst/)).toBeTruthy();
    expect(within(insp).getByText("pct_nav")).toBeTruthy();
    expect(within(insp).getByText("yahoo")).toBeTruthy();
    expect(within(insp).getByText("GBP")).toBeTruthy();
    expect(within(insp).getByText(/0\.8000/)).toBeTruthy();
    expect(within(insp).getByText("alex")).toBeTruthy();
    expect(within(insp).getByText(/14:05:12 UK/)).toBeTruthy();
    // Slippage: proposed 405 vs live 400 => +5.0000 USD, +125.0 bps
    expect(within(insp).getByText(/\+5\.0000 USD/)).toBeTruthy();
    expect(within(insp).getByText(/\+125\.0 bps/)).toBeTruthy();
    // Quantity cur -> post: 50 -> 150
    expect(within(insp).getByText(/50 → 150/)).toBeTruthy();
    // Risk limit breach (32.4% > 20%)
    expect(within(insp).getByTestId("risk-breaches").textContent).toContain("BREACH Max single name");

    // Keyboard j moves selection to AAPL
    fireEvent.keyDown(window, { key: "j" });
    await waitFor(() => expect(within(insp).getByText(/Trimming into strength/)).toBeTruthy());
    // Keyboard k moves back to MSFT
    fireEvent.keyDown(window, { key: "k" });
    await waitFor(() => expect(within(insp).getByText(/Strong Azure growth catalyst/)).toBeTruthy());
  });

  it("shows crossing warning when a proposal flips position from long to short", async () => {
    setupRoutes({
      p1Pending: [mkTrade({ side: "sell", quantity: "120" })],
      p1Pos: [mkPos({ quantity: "50" })],
    });
    render(<SignOff {...props} />);
    await screen.findByText(/Crossing warning: This will go short 70\./);
  });

  it("approves with button and with 'a' hotkey", async () => {
    const { calls } = setupRoutes({
      extra: [
        [
          "POST /api/portfolio/p1/trades/t1/approve",
          () => ({ body: { trade: mkTrade({ status: "booked", version: 3 }), position: mkPos({ quantity: "150" }) } }),
        ],
      ],
    });
    render(<SignOff {...props} />);
    await screen.findByRole("table", { name: "Pending sign-off queue" });

    fireEvent.keyDown(window, { key: "a" });
    await screen.findByText(/Approved buy 100 MSFT/);
    const post = calls.find((c) => c.method === "POST");
    expect(post?.path).toBe("/api/portfolio/p1/trades/t1/approve");
    expect(post?.body).toEqual({ version: 2 });
  });

  it("rejects with reason via 'r' hotkey focusing reason input (maxLength=500) and Confirm reject", async () => {
    const { calls } = setupRoutes({
      extra: [
        [
          "POST /api/portfolio/p1/trades/t1/reject",
          () => ({ body: { trade: mkTrade({ status: "rejected", version: 3, rejectionReason: "Too wide" }), position: mkPos() } }),
        ],
      ],
    });
    render(<SignOff {...props} />);
    await screen.findByRole("table", { name: "Pending sign-off queue" });

    fireEvent.keyDown(window, { key: "r" });
    const reasonInput = await screen.findByPlaceholderText("Reason for rejecting this proposal");
    expect(reasonInput.getAttribute("maxlength")).toBe("500");
    expect(document.activeElement).toBe(reasonInput);

    await userEvent.type(reasonInput, "Too wide vs live quote");
    await userEvent.click(screen.getByRole("button", { name: "Confirm reject" }));

    await screen.findByText(/Rejected buy 100 MSFT — Too wide vs live quote\./);
    const post = calls.find((c) => c.method === "POST");
    expect(post?.path).toBe("/api/portfolio/p1/trades/t1/reject");
    expect(post?.body).toEqual({ version: 2, reason: "Too wide vs live quote" });
  });

  it("preserves 409 version conflict on single reject and does not drop the row", async () => {
    setupRoutes({
      extra: [["POST /api/portfolio/p1/trades/t1/reject", () => conflict("Stale version")]],
    });
    render(<SignOff {...props} />);
    await screen.findByRole("table", { name: "Pending sign-off queue" });

    await userEvent.click(screen.getByRole("button", { name: "Reject" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm reject" }));

    await waitFor(() => {
      expect(screen.getAllByText(/Someone else changed this\. Refresh to see their version/).length).toBeGreaterThanOrEqual(1);
    });
    const queue = screen.getByRole("table", { name: "Pending sign-off queue" });
    expect(within(queue).getByText("MSFT")).toBeTruthy();
    expect(within(queue).getByText(/409 Conflict/)).toBeTruthy();
  });

  it("batch approves sequentially and preserves per-row 409 conflicts", async () => {
    const order: string[] = [];
    const t2 = mkTrade({ tradeId: "t2", symbol: "AAPL", securityId: "s2", createdAt: "2026-12-19T14:10:00Z", version: 5 });
    setupRoutes({
      p1Pending: [mkTrade({ tradeId: "t1", symbol: "MSFT", version: 2 }), t2],
      extra: [
        [
          "POST /api/portfolio/p1/trades/t1/approve",
          () => {
            order.push("t1");
            return { body: { trade: mkTrade({ status: "booked", version: 3 }), position: mkPos() } };
          },
        ],
        [
          "POST /api/portfolio/p1/trades/t2/approve",
          () => {
            order.push("t2");
            return conflict("Stale version");
          },
        ],
      ],
    });

    render(<SignOff {...props} />);
    await screen.findByRole("table", { name: "Pending sign-off queue" });

    await userEvent.click(screen.getByLabelText("Select MSFT t1"));
    await userEvent.click(screen.getByLabelText("Select AAPL t2"));
    await userEvent.click(screen.getByRole("button", { name: "Approve Selected (2)" }));

    await screen.findByText(/Approved 1, failed 1 \(1 version conflict\)\. Failed rows remain in queue\./);
    expect(order).toEqual(["t1", "t2"]);

    const queue = screen.getByRole("table", { name: "Pending sign-off queue" });
    expect(within(queue).queryByText("MSFT")).toBeNull();
    expect(within(queue).getByText("AAPL")).toBeTruthy();
    expect(within(queue).getByText(/409 Conflict/)).toBeTruthy();
  });

  it("gates trade role to read-only with Withdraw only on own proposals", async () => {
    signIn("trade");
    const own = mkTrade({ tradeId: "t_own", symbol: "MSFT", proposedBy: "alex", createdBy: "alex" });
    const other = mkTrade({ tradeId: "t_other", symbol: "AAPL", securityId: "s2", proposedBy: "sam", createdBy: "sam", createdAt: "2026-12-19T14:15:00Z" });
    const { calls } = setupRoutes({
      p1Pending: [own, other],
      extra: [
        [
          "POST /api/portfolio/p1/trades/t_own/cancel",
          () => ({ body: { trade: { ...own, status: "cancelled" }, position: mkPos() } }),
        ],
      ],
    });

    render(<SignOff {...props} />);
    await screen.findByRole("table", { name: "Pending sign-off queue" });

    // No PM controls or checkboxes
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
    expect(screen.queryByLabelText("Select all proposals")).toBeNull();

    // Own trade has Withdraw
    await userEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    await screen.findByText(/Withdrew proposal buy 100 MSFT/);
    expect(calls.find((c) => c.method === "POST")?.path).toBe("/api/portfolio/p1/trades/t_own/cancel");

    // Now AAPL (other user's proposal) is selected — no Withdraw button
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    expect(screen.getByText(/Proposed by sam/)).toBeTruthy();
  });

  it.each(["view", "research"] as const)("shows read-only queue and required-role notice for %s role", async (role) => {
    signIn(role);
    setupRoutes();
    render(<SignOff {...props} />);
    await screen.findByRole("table", { name: "Pending sign-off queue" });

    expect(screen.getByText(/Requires pm or admin/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
    expect(screen.queryByLabelText("Select all proposals")).toBeNull();
  });
});

describe("Book inline reject and Sign-off launcher", () => {
  it("requires inline confirmation with optional reason before rejecting and opens TRADE SIGN", async () => {
    const openSpy = vi.fn();
    const pending = mkTrade();
    const { calls } = mockFetch([
      ["GET /api/portfolio/p1/trades?status=proposed&limit=200", [pending]],
      ["GET /api/portfolio/p1/trades", []],
      ["GET /api/portfolio/p1/positions", [mkPos()]],
      ["GET /api/risk/limits", { limits: [] }],
      ["GET /api/portfolio", [PORTFOLIOS[0]]],
      [
        "POST /api/portfolio/p1/trades/t1/reject",
        () => ({ body: { trade: { ...pending, status: "rejected" }, position: mkPos() } }),
      ],
    ]);

    render(
      <OpenCommandContext.Provider value={openSpy}>
        <Book ticker={null} subpage="" options={{}} />
      </OpenCommandContext.Provider>,
    );

    const signBtn = await screen.findByRole("button", { name: "Sign-off queue (1)" });
    await userEvent.click(signBtn);
    expect(openSpy).toHaveBeenCalledWith("TRADE", { subpage: "SIGN" });

    // Clicking Reject must NOT fire POST immediately
    await userEvent.click(await screen.findByRole("button", { name: "Reject" }));
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    const reasonInput = screen.getByPlaceholderText("Reason (optional)");
    expect(reasonInput.getAttribute("maxlength")).toBe("500");
    await userEvent.type(reasonInput, "Size too large");
    await userEvent.click(screen.getByRole("button", { name: "Confirm reject" }));

    await screen.findByText(/Rejected buy 100 MSFT/);
    const post = calls.find((c) => c.method === "POST");
    expect(post?.body).toEqual({ version: 2, reason: "Size too large" });
  });
});

describe("TradeGrid Note column", () => {
  it("renders truncated trade note with full text tooltip", () => {
    const fullNote = "This is a long trader rationale explaining the conviction behind the sizing and entry level.";
    render(<TradeGrid label="Trades" trades={[mkTrade({ note: fullNote })]} />);
    const table = screen.getByRole("table", { name: "Trades" });
    expect(within(table).getByText("Note")).toBeTruthy();
    const cellSpan = within(table).getByTitle(fullNote);
    expect(cellSpan.textContent).toBe(fullNote);
    expect(cellSpan.style.textOverflow).toBe("ellipsis");
  });
});
