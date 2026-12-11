import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OptionsContext } from "@shared/ui";
import { mockFetch, signIn } from "@shared/testing/mockFetch";
import Fa, { readFaOptions } from "../pages/Fa";
import Fil from "../pages/Fil";
import { emptyFundamentals, filingsResponse, fundamentals, nvda, quote, quotes, resetMarket } from "./fixtures";

const props = (options: Record<string, string> = {}) => ({ ticker: "NVDA", subpage: "FA", options });
const q40 = ["GET /api/market/quotes", quotes({ s1: quote("40") })] as [string, unknown];
const routes = (fa: unknown = fundamentals()): Parameters<typeof mockFetch>[0] => [
  ["GET /api/listings/resolve/NVDA", [nvda]],
  q40,
  ["GET /api/fundamentals/XNAS%3ANVDA/filings", filingsResponse()],
  ["GET /api/fundamentals/XNAS%3ANVDA", fa],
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

const rowOf = (name: string) => screen.getByText(name).closest("tr") as HTMLElement;
const cellsOf = (name: string) => within(rowOf(name)).getAllByRole("cell").map((c) => c.textContent);

describe("SEC FA", () => {
  it("reads options with defaults", () => {
    expect(readFaOptions({})).toEqual({ view: "SUM", period: "A", years: 5 });
    expect(readFaOptions({ view: "ratio", period: "q", years: "10" })).toEqual({ view: "RATIO", period: "Q", years: 10 });
    expect(readFaOptions({ view: "zzz", years: "7" })).toEqual({ view: "SUM", period: "A", years: 5 });
  });

  it("shows the annual summary with periods, values and a TTM column", async () => {
    mockFetch(routes());
    render(<Fa {...props()} />);
    await screen.findByText("Revenue");
    const heads = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(heads).toEqual(expect.arrayContaining(["FY2023", "FY2024", "FY2025", "TTM"]));
    expect(heads.indexOf("FY2023")).toBeLessThan(heads.indexOf("FY2025"));
    expect(cellsOf("Revenue")).toEqual(["Revenue", "80.0", "100.0", "120.0", "120.0"]);
    expect(cellsOf("Diluted EPS")).toEqual(["Diluted EPS", "1.00", "1.50", "2.00", "2.00"]);
    expect(cellsOf("Free cash flow")[3]).toBe("8.0");
    expect(cellsOf("Gross margin")[3]).toBe("50.0%");
    expect(cellsOf("Net margin")[3]).toBe("20.0%");
    expect(screen.getByText("Revenue").getAttribute("title")).toBe("Revenues");
    expect(screen.getByText("Cash").getAttribute("title")).toBeNull();
  });

  it("shows the valuation strip at today's price", async () => {
    mockFetch(routes());
    render(<Fa {...props()} />);
    const strip = await screen.findByLabelText("Valuation");
    await vi.waitFor(() => expect(strip.textContent).toContain("Market cap4.0B"));
    expect(strip.textContent).toContain("P/E20.0x");
    expect(strip.textContent).toContain("P/B20.0x");
    expect(strip.textContent).toContain("EV/Sales33.2x");
    expect(strip.textContent).toContain("Dividend yield2.0%");
    expect(strip.textContent).toContain("FCF yield0.8%");
  });

  it("shows n/a in the strip when the quote currency differs", async () => {
    mockFetch(routes().map((r) => (r[0] === q40[0] ? ["GET /api/market/quotes", quotes({ s1: quote("40", { currency: "GBP" }) })] : r)) as Parameters<typeof mockFetch>[0]);
    render(<Fa {...props()} />);
    const strip = await screen.findByLabelText("Valuation");
    await screen.findByText("Revenue");
    expect(strip.textContent).toContain("P/E" + "n/a");
    expect(strip.textContent).toContain("Market capn/a");
  });

  it("marks derived values with a title", async () => {
    mockFetch(routes());
    render(<Fa {...props({ period: "Q", view: "IS" })} />);
    await screen.findByText("Gross profit");
    const marks = screen.getAllByLabelText("Derived");
    expect(marks).toHaveLength(2);
    expect(marks[0]?.parentElement?.getAttribute("title")).toBe("Derived as full year minus first nine months");
    expect(screen.queryByRole("columnheader", { name: "TTM" })).toBeNull();
    expect(screen.getAllByRole("columnheader")).toHaveLength(8);
    expect(cellsOf("Diluted shares")[1]).toBe("100.0");
  });

  it("shows only the lines of the statement", async () => {
    mockFetch(routes());
    render(<Fa {...props({ view: "BS" })} />);
    await screen.findByText("Total assets");
    expect(screen.getByText("Shareholders' equity")).toBeTruthy();
    expect(screen.queryByText("Revenue")).toBeNull();
  });

  it("shows the ratio rows", async () => {
    mockFetch(routes());
    render(<Fa {...props({ view: "RATIO" })} />);
    await screen.findByText("Gross margin");
    for (const l of ["Operating margin", "Net margin", "Revenue growth", "EPS growth", "Return on equity", "Debt to equity"]) expect(screen.getByText(l)).toBeTruthy();
    expect(cellsOf("Revenue growth")).toEqual(["Revenue growth", "n/a", "25.0%", "20.0%"]);
    expect(cellsOf("Debt to equity")[3]).toBe("15.0%");
  });

  it("calls setOptions from the toggle buttons", async () => {
    mockFetch(routes());
    const setOptions = vi.fn();
    render(
      <OptionsContext.Provider value={setOptions}>
        <Fa {...props()} />
      </OptionsContext.Provider>,
    );
    await screen.findByText("Revenue");
    await userEvent.click(within(screen.getByRole("group", { name: "View" })).getByRole("button", { name: "IS" }));
    await userEvent.click(within(screen.getByRole("group", { name: "Period" })).getByRole("button", { name: "Quarterly" }));
    await userEvent.click(within(screen.getByRole("group", { name: "Years" })).getByRole("button", { name: "10" }));
    expect(setOptions.mock.calls).toEqual([[{ view: "IS" }], [{ period: "Q" }], [{ years: "10" }]]);
  });

  it("limits annual columns to the years option", async () => {
    mockFetch(routes());
    render(<Fa {...props({ years: "5" })} />);
    await screen.findByText("Revenue");
    cleanup();
    mockFetch(routes(fundamentals({ annual: fundamentals().annual.slice(1) })));
    render(<Fa {...props()} />);
    await screen.findByText("Revenue");
    expect(screen.queryByRole("columnheader", { name: "FY2023" })).toBeNull();
  });

  it.each([
    ["not_us", "Financials are for US filers only for now."],
    ["no_filer", "No SEC filer found for this ticker."],
    ["sec_error", "Could not reach the SEC. Try again later."],
    [null, "No company financials for this security."],
  ])("says so for reason %s", async (reason, text) => {
    mockFetch(routes(emptyFundamentals(reason)));
    render(<Fa {...props()} />);
    await screen.findByText(text);
  });

  it("shows data with a note when stale or the SEC is down", async () => {
    mockFetch(routes(fundamentals({ stale: true, reason: "sec_error" })));
    render(<Fa {...props()} />);
    await screen.findByText("Showing an older copy of the filings data.");
    expect(screen.getByText("Could not reach the SEC. Showing the last copy we have.")).toBeTruthy();
  });

  it("shows loading, then an error when the call fails", async () => {
    mockFetch([["GET /api/listings/resolve/NVDA", [nvda]], q40]);
    render(<Fa {...props()} />);
    await screen.findByText("Could not load the financials.");
  });
});

describe("SEC FIL", () => {
  const filProps = { ticker: "NVDA", subpage: "FIL", options: {} };

  it("lists filings with the header and links", async () => {
    mockFetch(routes());
    render(<Fil {...filProps} />);
    await screen.findByText("Results");
    expect(screen.getByText("Semiconductors & Related Devices. Fiscal year ends 26 Jan")).toBeTruthy();
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(expect.arrayContaining(["Form", "Filed", "Period", "Description"]));
    const links = screen.getAllByRole("link", { name: "Open" });
    expect(links).toHaveLength(5);
    const first = links.find((l) => l.getAttribute("href") === "https://www.sec.gov/Archives/a2.htm");
    expect(first?.getAttribute("target")).toBe("_blank");
    expect(first?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByText("20 Nov 2026")).toBeTruthy();
  });

  it("filters by form", async () => {
    mockFetch(routes());
    render(<Fil {...filProps} />);
    await screen.findByText("Results");
    const group = within(screen.getByRole("group", { name: "Form" }));
    await userEvent.click(group.getByRole("button", { name: "Insider" }));
    expect(screen.getAllByRole("link", { name: "Open" })).toHaveLength(2);
    await userEvent.click(group.getByRole("button", { name: "10-K" }));
    expect(screen.getAllByRole("link", { name: "Open" })).toHaveLength(1);
    await userEvent.click(group.getByRole("button", { name: "8-K" }));
    expect(screen.getAllByRole("link", { name: "Open" })).toHaveLength(1);
    await userEvent.click(group.getByRole("button", { name: "All" }));
    expect(screen.getAllByRole("link", { name: "Open" })).toHaveLength(5);
  });

  it.each([
    ["not_us", "Filings are for US filers only for now."],
    ["no_filer", "No SEC filer found for this ticker."],
    ["sec_error", "Could not reach the SEC. Try again later."],
  ])("says so for reason %s", async (reason, text) => {
    mockFetch([["GET /api/listings/resolve/NVDA", [nvda]], ["GET /api/fundamentals/XNAS%3ANVDA/filings", filingsResponse({ filings: [], reason, entityName: null, industry: null })]]);
    render(<Fil {...filProps} />);
    await screen.findByText(text);
  });
});
