import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActiveTickerContext, SubpageContext } from "@shared/ui";
import { conflict, mockFetch, signIn } from "@shared/testing/mockFetch";
import manifest from "../manifest";
import List, { mergeHits } from "../pages/List";
import Add from "../pages/Add";
import Edit from "../pages/Edit";

const props = (over: { ticker?: string | null } = {}) => ({ ticker: over.ticker ?? null, subpage: "", options: {} });
const vod = { securityId: "s1", symbol: "VOD", exchange: "XLON", name: "Vodafone Group", assetClass: "equity", currency: "GBP", isin: "GB00BH4HKS39", active: true, version: 3 };

beforeEach(() => signIn("admin"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SEC manifest", () => {
  it("declares the brief", () => {
    expect(manifest.command).toBe("SEC");
    expect(manifest.group).toBe("reference");
    expect(Object.keys(manifest.subpages)).toEqual(["", "DES", "GP", "PRICE", "FA", "FIL", "ADD", "EDIT"]);
    expect(manifest.writes).toEqual(["securities", "market"]);
    expect(manifest.examples).toEqual([
      "SEC", "SEC NVDA", "SEC NVDA DES", "SEC NVDA GP range=5Y bar=1W", "SEC NVDA GP ind=BB", "SEC NVDA GP ind=RSI scale=log", "SEC NVDA GP vs=SPY", "SEC NVDA GP ccy=GBP",
      "SEC VOD PRICE", "SEC NVDA PRICE period=M", "SEC NVDA FA", "SEC NVDA FA view=IS period=Q", "SEC NVDA FA view=IS mode=std", "SEC NVDA FA view=EQ", "SEC NVDA FA view=NOTES", "SEC NVDA FA view=RATIO", "SEC NVDA FIL",
      "SEC ADD", "SEC VOD EDIT",
    ]);
    expect(Object.keys(manifest.options)).toEqual(["range", "bar", "ccy", "vs", "ma", "ind", "scale", "target", "days", "period", "view", "years", "periods", "mode", "from", "to"]);
    expect(manifest.subpages[""]?.title).toBe("Overview");
    expect(manifest.subpages["FA"]?.title).toBe("Financials");
    expect(manifest.subpages["FIL"]?.title).toBe("Filings");
    expect(manifest.minRole).toBe("view");
  });
});

describe("SEC search", () => {
  const sec = (symbol: string, exchange: string, name: string, securityId: string) => ({ securityId, symbol, exchange, name, assetClass: "equity", currency: "USD" });
  const dir = (symbol: string, name: string, securityId: string | null, assetClass: "equity" | "etf" = "equity") => ({
    directoryId: `XNAS:${symbol}`, symbol, exchange: "XNAS", name, assetClass, currency: "USD", securityId,
  });
  const routes: Parameters<typeof mockFetch>[0] = [
    ["GET /api/securities/search?q=nv", [sec("NVDA", "XNAS", "NVIDIA Corp", "s1")]],
    ["GET /api/directory/search?q=nv", [dir("NVDA", "NVIDIA Corp", "s1"), dir("NVDL", "GraniteShares 2x NVDA", null, "etf"), dir("NVDS", "Short NVDA", "s7")]],
  ];

  it("shows a hint with no query and focuses the box", () => {
    const { calls } = mockFetch([]);
    render(<List {...props()} />);
    expect(screen.getByText(/Type a symbol or company name/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Search"));
    expect(calls).toHaveLength(0);
  });

  it("merges both searches, securities first, without duplicates, and marks held or added", async () => {
    const { calls } = mockFetch(routes);
    render(<List {...props()} />);
    await userEvent.type(screen.getByLabelText("Search"), "nv");
    await screen.findByText("GraniteShares 2x NVDA");
    const rows = screen.getAllByRole("row").filter((r) => r.hasAttribute("data-row"));
    expect(rows.map((r) => r.textContent)).toEqual([
      "NVDAXNASNVIDIA CorpequityHeld/Added",
      "NVDLXNASGraniteShares 2x NVDAetf",
      "NVDSXNASShort NVDAequityHeld/Added",
    ]);
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent?.replace(/[^A-Za-z]/g, ""))).toEqual(["Symbol", "Exchange", "Name", "Type", "Status"]);
    expect(calls.filter((c) => c.path.startsWith("/api/securities/search")).length).toBe(1);
    expect(calls.some((c) => c.path.includes("limit=25"))).toBe(true);
  });

  it("debounces typing into one search", async () => {
    const { calls } = mockFetch(routes);
    render(<List {...props()} />);
    await userEvent.type(screen.getByLabelText("Search"), "nv");
    await screen.findByText("GraniteShares 2x NVDA");
    expect(calls.filter((c) => c.path.startsWith("/api/securities/search"))).toHaveLength(1);
  });

  it("sets the active ticker and opens DES on a row click", async () => {
    mockFetch(routes);
    const setTicker = vi.fn();
    const setSubpage = vi.fn();
    render(
      <ActiveTickerContext.Provider value={setTicker}>
        <SubpageContext.Provider value={setSubpage}>
          <List {...props()} />
        </SubpageContext.Provider>
      </ActiveTickerContext.Provider>,
    );
    await userEvent.type(screen.getByLabelText("Search"), "nv");
    await userEvent.click(await screen.findByText("GraniteShares 2x NVDA"));
    expect(setTicker).toHaveBeenCalledWith("NVDL");
    expect(setSubpage).toHaveBeenCalledWith("DES");
  });

  it("still shows results when one search fails, and an error when both fail", async () => {
    mockFetch([["GET /api/securities/search", () => ({ status: 500, body: { error: { code: "internal", message: "Boom" } } })], routes[1] as [string, unknown]]);
    render(<List {...props()} />);
    await userEvent.type(screen.getByLabelText("Search"), "nv");
    await screen.findByText("GraniteShares 2x NVDA");
    cleanup();
    const fail = () => ({ status: 500, body: { error: { code: "internal", message: "Boom" } } });
    mockFetch([["GET /api/securities/search", fail], ["GET /api/directory/search", fail]]);
    render(<List {...props()} />);
    await userEvent.type(screen.getByLabelText("Search"), "nv");
    await screen.findByText("Could not search.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("says when nothing matches", async () => {
    mockFetch([["GET /api/securities/search", []], ["GET /api/directory/search", []]]);
    render(<List {...props()} />);
    await userEvent.type(screen.getByLabelText("Search"), "zzz");
    await screen.findByText(/No ticker matches "zzz"/);
  });

  it("shows the add button to admins only", () => {
    mockFetch([]);
    render(<List {...props()} />);
    expect(screen.getByRole("button", { name: "Add security" })).toBeTruthy();
    cleanup();
    signIn("view");
    render(<List {...props()} />);
    expect(screen.queryByRole("button", { name: "Add security" })).toBeNull();
  });

  it("opens ADD from the add button", async () => {
    mockFetch([]);
    const setSubpage = vi.fn();
    render(
      <SubpageContext.Provider value={setSubpage}>
        <List {...props()} />
      </SubpageContext.Provider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Add security" }));
    expect(setSubpage).toHaveBeenCalledWith("ADD");
  });

  it("caps the merged list at 25 and de-duplicates by exchange and symbol", () => {
    const own = Array.from({ length: 20 }, (_, i) => sec(`A${i}`, "XNAS", "A", `s${i}`));
    const dirs = Array.from({ length: 25 }, (_, i) => dir(`A${i}`, "A dir", null));
    const merged = mergeHits(own, dirs);
    expect(merged).toHaveLength(25);
    expect(merged.filter((r) => r.added)).toHaveLength(20);
    expect(new Set(merged.map((r) => r.key)).size).toBe(25);
    expect(mergeHits([sec("VOD", "XLON", "Vodafone", "s2")], [dir("VOD", "Other", null)]).map((r) => r.exchange)).toEqual(["XLON", "XNAS"]);
  });

  it("shows DES for the ticker when one is given, and says when it is unknown", async () => {
    mockFetch([["GET /api/listings/resolve/NVDA", [{ listingId: "XNAS:NVDA", symbol: "NVDA", exchange: "XNAS", name: "NVIDIA Corp", assetClass: "equity", currency: "USD", securityId: null, active: true, source: "directory" }]]]);
    render(<List {...props({ ticker: "NVDA" })} />);
    await screen.findByText("NVIDIA Corp");
    cleanup();
    mockFetch([]);
    render(<List {...props({ ticker: "NOPE" })} />);
    await screen.findByText("No ticker NOPE. Try SEC to search.");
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
