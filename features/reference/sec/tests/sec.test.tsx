import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActiveTickerContext } from "@shared/ui";
import { conflict, mockFetch, signIn, type Call } from "@shared/testing/mockFetch";
import manifest from "../manifest";
import List from "../pages/List";
import Add from "../pages/Add";
import Edit from "../pages/Edit";
import Price, { priceProblem } from "../pages/Price";
import { resetPriceStore } from "@shared/market";

const props = (over: { ticker?: string | null } = {}) => ({ ticker: over.ticker ?? null, subpage: "", options: {} });
const vod = { securityId: "s1", symbol: "VOD", exchange: "XLON", name: "Vodafone Group", assetClass: "equity", currency: "GBP", isin: "GB00BH4HKS39", active: true, version: 3 };
const msft = { securityId: "s2", symbol: "MSFT", exchange: "XNAS", name: "Microsoft", assetClass: "equity", currency: "USD", isin: null, active: true, version: 1 };

beforeEach(() => signIn("admin"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SEC manifest", () => {
  it("declares the brief", () => {
    expect(manifest.command).toBe("SEC");
    expect(manifest.group).toBe("reference");
    expect(Object.keys(manifest.subpages)).toEqual(["", "ADD", "EDIT", "PRICE"]);
    expect(manifest.writes).toEqual(["securities", "market"]);
    expect(manifest.examples).toContain("SEC VOD PRICE");
    expect(manifest.minRole).toBe("view");
  });
});

describe("SEC list", () => {
  it("lists securities, filters as you type and sets the active ticker on a row click", async () => {
    mockFetch([["GET /api/securities?", [vod, msft]]]);
    const setTicker = vi.fn();
    render(
      <ActiveTickerContext.Provider value={setTicker}>
        <List {...props()} />
      </ActiveTickerContext.Provider>,
    );
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
    await screen.findByText("Vodafone Group");
    expect(screen.getByText("Microsoft")).toBeTruthy();
    await userEvent.type(screen.getByLabelText("Search"), "vod");
    expect(screen.queryByText("Microsoft")).toBeNull();
    await userEvent.click(screen.getByText("Vodafone Group"));
    expect(setTicker).toHaveBeenCalledWith("VOD");
  });

  it("shows the add button to admins only", async () => {
    mockFetch([["GET /api/securities?", [vod]]]);
    render(<List {...props()} />);
    await screen.findByText("Vodafone Group");
    expect(screen.getByRole("button", { name: "Add security" })).toBeTruthy();
    cleanup();
    signIn("view");
    render(<List {...props()} />);
    await screen.findByText("Vodafone Group");
    expect(screen.queryByRole("button", { name: "Add security" })).toBeNull();
  });

  it("shows an empty line and an error with retry", async () => {
    mockFetch([["GET /api/securities?", []]]);
    render(<List {...props()} />);
    await screen.findByText(/No securities yet/);
    cleanup();
    mockFetch([["GET /api/securities?", () => ({ status: 500, body: { error: { code: "internal", message: "Boom" } } })]]);
    render(<List {...props()} />);
    await screen.findByText("Could not load securities.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("shows one security's details with a ticker, and an edit button for admins", async () => {
    mockFetch([["GET /api/securities/resolve/VOD", [vod]]]);
    render(<List {...props({ ticker: "VOD" })} />);
    await screen.findByText("GB00BH4HKS39");
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
  });

  it("says when a ticker is unknown", async () => {
    mockFetch([]);
    render(<List {...props({ ticker: "NOPE" })} />);
    await screen.findByText(/No security NOPE/);
  });
});

describe("SEC add", () => {
  it("shows the no-permission line to non-admins", () => {
    signIn("trade");
    render(<Add />);
    expect(screen.getByText("Your role cannot do this. Needs admin.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add security" })).toBeNull();
  });

  it("posts the new security and clears the form", async () => {
    const { calls } = mockFetch([["POST /api/securities", () => ({ status: 201, body: { ...vod } })]]);
    render(<Add />);
    await userEvent.type(screen.getByLabelText("Symbol"), "vod");
    await userEvent.selectOptions(screen.getByLabelText("Exchange"), "XLON");
    await userEvent.type(screen.getByLabelText("Name"), "Vodafone Group");
    await userEvent.type(screen.getByLabelText("Currency"), "gbp");
    await userEvent.type(screen.getByLabelText("ISIN"), "gb00bh4hks39{Enter}");
    await screen.findByText("Added VOD on XLON.");
    expect(calls[0]?.body).toEqual({ symbol: "VOD", exchange: "XLON", name: "Vodafone Group", assetClass: "equity", currency: "GBP", isin: "GB00BH4HKS39" });
    expect((screen.getByLabelText("Symbol") as HTMLInputElement).value).toBe("");
  });

  it("explains when to use it and has no Find box", () => {
    render(<Add />);
    expect(screen.getByText(/US tickers are already in the directory/)).toBeTruthy();
    expect(screen.queryByLabelText("Find")).toBeNull();
  });

  it("validates before sending", async () => {
    const { calls } = mockFetch([]);
    render(<Add />);
    await userEvent.type(screen.getByLabelText("Symbol"), "VOD");
    await userEvent.type(screen.getByLabelText("Name"), "Vodafone{Enter}");
    expect((await screen.findByRole("alert")).textContent).toMatch(/Currency/);
    expect(calls).toHaveLength(0);
  });

  it("shows a duplicate as one line and keeps the input", async () => {
    mockFetch([["POST /api/securities", () => conflict("VOD already exists on XLON.")]]);
    render(<Add />);
    await userEvent.type(screen.getByLabelText("Symbol"), "VOD");
    await userEvent.type(screen.getByLabelText("Name"), "Vodafone");
    await userEvent.type(screen.getByLabelText("Currency"), "GBP{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("VOD already exists on XLON.");
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Vodafone");
  });
});

describe("SEC edit", () => {
  it("is refused for non-admins", () => {
    signIn("view");
    render(<Edit {...props({ ticker: "VOD" })} />);
    expect(screen.getByText("Your role cannot do this. Needs admin.")).toBeTruthy();
  });

  it("locks symbol, exchange and currency, and sends only the changes with the version", async () => {
    const { calls } = mockFetch([
      ["GET /api/securities/resolve/VOD", [vod]],
      ["PATCH /api/securities/s1", () => ({ body: { ...vod, name: "Vodafone plc", version: 4 } })],
    ]);
    render(<Edit {...props({ ticker: "VOD" })} />);
    const name = await screen.findByLabelText("Name");
    expect((screen.getByLabelText("Symbol") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("Exchange") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("Currency") as HTMLInputElement).disabled).toBe(true);
    await userEvent.clear(name);
    await userEvent.type(name, "Vodafone plc{Enter}");
    await screen.findByText("Saved VOD.");
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ version: 3, name: "Vodafone plc" });
  });

  it("shows the conflict message and keeps the typed input", async () => {
    mockFetch([
      ["GET /api/securities/resolve/VOD", [vod]],
      ["PATCH /api/securities/s1", () => conflict()],
    ]);
    render(<Edit {...props({ ticker: "VOD" })} />);
    const name = await screen.findByLabelText("Name");
    await userEvent.clear(name);
    await userEvent.type(name, "Mine{Enter}");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Someone else changed this. Refresh to see their version");
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Mine");
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  });

  it("asks for a ticker", () => {
    mockFetch([]);
    render(<Edit {...props()} />);
    expect(screen.getByText(/Edit needs a ticker/)).toBeTruthy();
  });
});

describe("SEC price", () => {
  const history = [
    { date: "2026-12-09", close: "72.5", source: "manual" },
    { date: "2026-12-08", close: "71", source: "twelvedata" },
  ];
  const vodx = { ...vod, securityId: "s9", currency: "GBX" };
  const routes: Parameters<typeof mockFetch>[0] = [
    ["GET /api/securities/resolve/VOD", [vodx]],
    ["GET /api/market/prices/s9", history],
    ["GET /api/market/quotes", { base: "GBP", quotes: { s9: { price: "72.5", previousClose: null, currency: "GBX", asOf: "2026-12-09T00:00:00Z", source: "manual", marketOpen: null, stale: false } }, missing: {}, fx: {}, budget: { usedToday: 0, dailyLimit: 800, noKey: false } }],
    ["PUT /api/market/prices/s9/", (c: Call) => ({ body: { date: c.path.slice(-10), close: "73.25", source: "manual" } })],
  ];
  beforeEach(() => {
    resetPriceStore();
    signIn("trade");
  });
  afterEach(() => resetPriceStore());

  it("asks for a ticker", () => {
    mockFetch([]);
    render(<Price {...props()} />);
    expect(screen.getByText("Type SEC <SYMBOL> PRICE.")).toBeTruthy();
  });

  it("lists closes newest first, saves a typed close and reloads", async () => {
    const { calls } = mockFetch(routes);
    render(<Price {...props({ ticker: "VOD" })} />);
    await screen.findByText("9 Dec 2026");
    const rows = screen.getAllByRole("row").filter((r) => r.hasAttribute("data-row"));
    expect(rows.map((r) => r.textContent)).toEqual(["9 Dec 202672.50manual", "8 Dec 202671.00twelvedata"]);
    await screen.findByText(/typed-in close, 9 Dec 2026/);
    const close = screen.getByLabelText("Close (GBX, pence)");
    await userEvent.type(close, "73.25");
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-12-10" } });
    await userEvent.click(screen.getByRole("button", { name: "Save close" }));
    await screen.findByText(/Saved VOD close/);
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.path).toBe("/api/market/prices/s9/2026-12-10");
    expect(put.body).toEqual({ close: "73.25" });
    await waitFor(() => expect(calls.filter((c) => c.path.startsWith("/api/market/prices/s9?")).length).toBe(2));
    expect(calls.filter((c) => c.path.startsWith("/api/market/quotes")).length).toBeGreaterThanOrEqual(2);
  });

  it("rejects a future date and a bad close without calling the API", async () => {
    const { calls } = mockFetch(routes);
    render(<Price {...props({ ticker: "VOD" })} />);
    await screen.findByText("9 Dec 2026");
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2099-01-01" } });
    await userEvent.type(screen.getByLabelText("Close (GBX, pence)"), "5{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("The date cannot be in the future.");
    expect(priceProblem("2026-12-10", "0", "2026-12-10")).toBe("Enter the close as a positive number.");
    expect(priceProblem("2026-12-10", "", "2026-12-10")).toBe("Enter the close as a positive number.");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("shows the table but no form to the view role", async () => {
    signIn("view");
    mockFetch(routes);
    render(<Price {...props({ ticker: "VOD" })} />);
    await screen.findByText("9 Dec 2026");
    expect(screen.queryByLabelText("Close (GBX, pence)")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save close" })).toBeNull();
    expect(screen.getByText("Your role cannot do this. Needs trade.")).toBeTruthy();
  });
});
