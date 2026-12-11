import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SubpageContext } from "@shared/ui";
import { mockFetch, PORTFOLIO, signIn } from "@shared/testing/mockFetch";
import Des from "../pages/Des";
import { aapl, detail, filingsResponse, fundamentals, nvda, POSITION, quote, quotes, resetMarket, trade, vod } from "./fixtures";

const props = (ticker: string | null) => ({ ticker, subpage: "DES", options: {} });
const fx = { USD: { rate: "0.8", asOf: "2026-12-09T21:00:00Z", source: "twelvedata", stale: false } };

const heldRoutes = (): Parameters<typeof mockFetch>[0] => [
  ["GET /api/listings/resolve/NVDA", [nvda]],
  ["GET /api/market/logo/", { url: "https://logo.test/nvda.png" }],
  ["GET /api/market/quotes", quotes({ s1: quote("500", { previousClose: "490", detail }) }, fx)],
  ["GET /api/portfolio/p1/positions", [POSITION]],
  ["GET /api/portfolio/p1/trades", [trade({ tradeDate: "2026-06-01" }), trade({ tradeId: "t2", tradeDate: "2026-09-15", side: "sell" }), trade({ tradeId: "t3", tradeDate: "2020-01-01", status: "cancelled" })]],
  ["GET /api/portfolio", PORTFOLIO],
  ["GET /api/fundamentals/XNAS%3ANVDA/filings", filingsResponse()],
  ["GET /api/fundamentals/XNAS%3ANVDA", fundamentals()],
];

beforeEach(() => {
  resetMarket();
  signIn("view");
});
afterEach(() => {
  resetMarket();
  cleanup();
  vi.unstubAllGlobals();
});

describe("SEC DES", () => {
  it("asks for a ticker and says when it is unknown", async () => {
    mockFetch([]);
    render(<Des {...props(null)} />);
    expect(screen.getByText("Type SEC <SYMBOL> DES.")).toBeTruthy();
    cleanup();
    render(<Des {...props("NOPE")} />);
    await screen.findByText("No ticker NOPE. Try SEC to search.");
  });

  it("shows the header, quote strip, 52-week bar and Held tag", async () => {
    mockFetch(heldRoutes());
    render(<Des {...props("NVDA")} />);
    await screen.findByText("NVIDIA Corp");
    expect(screen.getByRole("heading", { name: "NVDA" })).toBeTruthy();
    expect(screen.getByText("XNAS")).toBeTruthy();
    expect(screen.getByText("equity, USD")).toBeTruthy();
    expect((await screen.findByAltText("NVDA logo")).getAttribute("src")).toBe("https://logo.test/nvda.png");
    await screen.findByText("Held");
    const strip = await screen.findByLabelText("Quote");
    expect(strip.textContent).toContain("Last500.00 USD");
    expect(strip.textContent).toContain("Change+10.00 (+2.04%)");
    expect(strip.textContent).toContain("Open495.00");
    expect(strip.textContent).toContain("High510.00");
    expect(strip.textContent).toContain("Low490.00");
    expect(strip.textContent).toContain("Volume1,500,000 vs avg 2,000,000");
    expect(screen.getByTestId("range-mark").style.left).toBe("50%");
    expect(screen.getByRole("img", { name: /52-week range 300 to 700/ })).toBeTruthy();
    expect(screen.getByText(/XNAS:NVDA · security s1/)).toBeTruthy();
  });

  it("shows our position with GBP value, unrealised P&L and trade dates", async () => {
    mockFetch(heldRoutes());
    render(<Des {...props("NVDA")} />);
    const dd = async (label: string, want: string) => {
      const term = await screen.findByText(label);
      await waitFor(() => expect(term.nextElementSibling?.textContent).toBe(want));
    };
    await dd("Quantity", "100");
    await dd("Average cost", "400.00 USD");
    await dd("Market value", "50,000.00 USD");
    await dd("Market value (GBP)", "40,000.00 GBP");
    await dd("Unrealised P&L", "+10,000.00 USD");
    await dd("First trade", "1 Jun 2026");
    await dd("Last trade", "15 Sep 2026");
    expect(screen.getByText("Trades are on PORT NVDA TRADES.")).toBeTruthy();
  });

  it("shows Not held for a directory-only ticker and loads no positions or trades", async () => {
    const { calls } = mockFetch([
      ["GET /api/listings/resolve/AAPL", [aapl]],
      ["GET /api/market/logo/", { url: null }],
      ["GET /api/market/quotes", quotes({ "XNAS:AAPL": quote("200", { previousClose: "205" }) })],
    ]);
    render(<Des {...props("AAPL")} />);
    await screen.findByText("Apple Inc");
    expect(screen.getAllByText("Not held").length).toBeGreaterThan(0);
    expect(screen.queryByText("Held")).toBeNull();
    // Logo falls back to the first letter.
    expect(screen.queryByAltText("AAPL logo")).toBeNull();
    expect(screen.getByText("A", { selector: ".sec-logo--letter" })).toBeTruthy();
    await screen.findByText(/−5.00/);
    expect(calls.some((c) => /\/(positions|trades)/.test(c.path))).toBe(false);
    expect(calls.some((c) => c.path.includes("XNAS%3AAAPL"))).toBe(true);
    expect(screen.getByText(/XNAS:AAPL · not in securities/)).toBeTruthy();
  });

  it("shows the typed-in close for a London security and no company facts line", async () => {
    const { calls } = mockFetch([
      ["GET /api/listings/resolve/VOD", [vod]],
      ["GET /api/market/logo/", { url: null }],
      ["GET /api/market/quotes", quotes({ s9: quote("72.5", { currency: "GBX", source: "manual", marketOpen: null, asOf: "2026-12-09T00:00:00Z" }) })],
      ["GET /api/portfolio/p1/positions", []],
      ["GET /api/portfolio", PORTFOLIO],
    ]);
    render(<Des {...props("VOD")} />);
    await screen.findByText(/Typed-in close, 9 Dec 2026/);
    expect(screen.queryByText("Company")).toBeNull();
    expect(calls.some((c) => c.path.includes("fundamentals"))).toBe(false);
    await screen.findByText("Not held", { selector: ".sec-tag" });
  });

  it("fills the Company block from the filings and fundamentals", async () => {
    mockFetch(heldRoutes());
    render(<Des {...props("NVDA")} />);
    const dd = async (label: string, want: string) => {
      const term = await screen.findByText(label);
      await waitFor(() => expect(term.nextElementSibling?.textContent).toBe(want));
    };
    await dd("Industry", "Semiconductors & Related Devices");
    await dd("Fiscal year end", "26 Jan");
    await dd("Shares outstanding", "100.0m as at 15 Nov 2026");
    await dd("Market cap (approx.)", "50.0B USD");
  });

  it("shows dots while the company data loads and links to FA and FIL", async () => {
    const { fn } = mockFetch(heldRoutes());
    const real = fn.getMockImplementation();
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes("/api/fundamentals") ? new Promise<Response>(() => undefined) : real?.(input, init),
    );
    const setSubpage = vi.fn();
    render(
      <SubpageContext.Provider value={setSubpage}>
        <Des {...props("NVDA")} />
      </SubpageContext.Provider>,
    );
    const term = await screen.findByText("Industry");
    expect(term.nextElementSibling?.textContent).toBe("...");
    await userEvent.click(screen.getByRole("button", { name: "Financials" }));
    await userEvent.click(screen.getByRole("button", { name: "Filings" }));
    expect(setSubpage.mock.calls).toEqual([["FA"], ["FIL"]]);
  });

  it("says when there is no SEC filer", async () => {
    mockFetch([
      ...heldRoutes().filter((r) => !String(r[0]).includes("fundamentals")),
      ["GET /api/fundamentals/XNAS%3ANVDA/filings", filingsResponse({ filings: [], reason: "no_filer" })],
      ["GET /api/fundamentals/XNAS%3ANVDA", fundamentals({ reason: "no_filer" })],
    ]);
    render(<Des {...props("NVDA")} />);
    await screen.findByText("No SEC filer found for this ticker.");
  });

  it("opens the Graph and Prices pages with buttons", async () => {
    mockFetch(heldRoutes());
    const setSubpage = vi.fn();
    render(
      <SubpageContext.Provider value={setSubpage}>
        <Des {...props("NVDA")} />
      </SubpageContext.Provider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Graph" }));
    await userEvent.click(screen.getByRole("button", { name: "Prices" }));
    expect(setSubpage.mock.calls).toEqual([["GP"], ["PRICE"]]);
  });

  it("offers a picker when the symbol is on several exchanges", async () => {
    mockFetch([...heldRoutes().slice(0, 0), ["GET /api/listings/resolve/NVDA", [nvda, { ...nvda, listingId: "XLON:NVDA", exchange: "XLON", securityId: null }]], ...heldRoutes().slice(1)]);
    render(<Des {...props("NVDA")} />);
    const select = await screen.findByLabelText("Exchange");
    await userEvent.selectOptions(select, "XLON:NVDA");
    await screen.findByText(/XLON:NVDA · not in securities/);
  });
});
