import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OptionsContext } from "@shared/ui";
import { mockFetch, signIn } from "@shared/testing/mockFetch";
import type { FundamentalsResponse, ReportedStatementsResponse } from "@shared/api";
import { buildFaAllSheets, faExportFilename, sliceReportedStatement } from "../fa";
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
    expect(readFaOptions({})).toEqual({ view: "SUM", period: "A", years: 5, periods: "5", mode: "reported" });
    expect(readFaOptions({ view: "ratio", period: "q", years: "10", mode: "std" })).toEqual({ view: "RATIO", period: "Q", years: 10, periods: "12", mode: "std" });
    expect(readFaOptions({ period: "q", periods: "16" })).toEqual({ view: "SUM", period: "Q", years: 5, periods: "16", mode: "reported" });
    expect(readFaOptions({ period: "a", periods: "all" })).toEqual({ view: "SUM", period: "A", years: 5, periods: "ALL", mode: "reported" });
    expect(readFaOptions({ period: "a", periods: "3" })).toEqual({ view: "SUM", period: "A", years: 5, periods: "3", mode: "reported" });
    expect(readFaOptions({ view: "eq" })).toEqual({ view: "EQ", period: "A", years: 5, periods: "5", mode: "reported" });
    expect(readFaOptions({ view: "notes" })).toEqual({ view: "NOTES", period: "A", years: 5, periods: "5", mode: "reported" });
    expect(readFaOptions({ view: "zzz", years: "7", mode: "bogus" })).toEqual({ view: "SUM", period: "A", years: 5, periods: "5", mode: "reported" });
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
    render(<Fa {...props({ period: "Q", view: "IS", mode: "std" })} />);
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
    render(<Fa {...props({ view: "BS", mode: "std" })} />);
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
    await userEvent.click(within(screen.getByRole("group", { name: "Periods" })).getByRole("button", { name: "10" }));
    expect(setOptions.mock.calls).toEqual([[{ view: "IS" }], [{ period: "Q" }], [{ periods: "10" }]]);
  });

  it("shows Periods toggle for both Annual and Quarterly and renders Export buttons", async () => {
    mockFetch(routes());
    const setOptions = vi.fn();
    render(
      <OptionsContext.Provider value={setOptions}>
        <Fa {...props({ period: "Q" })} />
      </OptionsContext.Provider>,
    );
    await screen.findByText("Revenue");
    const periodsGroup = within(screen.getByRole("group", { name: "Periods" }));
    for (const lbl of ["4", "8", "12", "16", "All"]) {
      expect(periodsGroup.getByRole("button", { name: lbl })).toBeTruthy();
    }
    await userEvent.click(periodsGroup.getByRole("button", { name: "8" }));
    expect(setOptions).toHaveBeenCalledWith({ periods: "8" });
    expect(screen.getByRole("button", { name: "Export Excel" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Export All (.xlsx)" })).toBeTruthy();
  });

  it("slices reported statements and builds Excel filenames and multi-sheet exports", () => {
    const stmt = {
      kind: "IS" as const,
      title: "Income Statement",
      unitNote: "$ in Millions",
      columns: [
        { label: "FY2022", endDate: "2022-12-31", span: "12M" },
        { label: "FY2023", endDate: "2023-12-31", span: "12M" },
        { label: "FY2024", endDate: "2024-12-31", span: "12M" },
      ],
      rows: [
        {
          key: "rev",
          label: "Revenue",
          tag: "us-gaap_Revenues",
          isCustom: false,
          isAbstract: false,
          isTotal: false,
          level: 0,
          values: [10, 20, 30],
          display: ["10", "20", "30"],
        },
      ],
    };
    const sliced = sliceReportedStatement(stmt, "4");
    expect(sliced.columns).toHaveLength(3);
    const sliced2 = sliceReportedStatement({ ...stmt, columns: [...stmt.columns, { label: "FY2025", endDate: "2025-12-31", span: "12M" }], rows: [{ ...stmt.rows[0]!, values: [10, 20, 30, 40], display: ["10", "20", "30", "40"] }] }, "3");
    expect(sliced2.columns.map((c) => c.label)).toEqual(["FY2023", "FY2024", "FY2025"]);
    expect(sliced2.rows[0]?.values).toEqual([20, 30, 40]);

    expect(faExportFilename("nvda", "IS", "Q")).toBe("NVDA_FA_IS_Q.xlsx");
    expect(faExportFilename("brk/b", "ALL", "A")).toBe("BRK_B_FA_ALL_A.xlsx");

    const stmts: ReportedStatementsResponse = {
      listingId: "XNAS:NVDA",
      cik: "0001045810",
      entityName: "NVIDIA Corp",
      mode: "A",
      statements: { IS: stmt, EQ: { ...stmt, kind: "EQ", title: "Stockholders' Equity" } },
      catalog: [],
      filings: [],
      stale: false,
      reason: null,
    };
    const sheets = buildFaAllSheets({
      r: fundamentals() as unknown as FundamentalsResponse,
      stmts,
      period: "A",
      periods: "5",
    });
    expect(sheets.map((s) => s.name)).toEqual([
      "Summary",
      "Income Statement",
      "Balance Sheet",
      "Cash Flow",
      "Equity",
      "Ratios",
    ]);
  });

  it("triggers xlsx download on Export Excel click", async () => {
    mockFetch(routes());
    const createUrl = vi.fn(() => "blob:mock-xlsx");
    const revokeUrl = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL: createUrl, revokeObjectURL: revokeUrl });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    render(<Fa {...props()} />);
    await screen.findByText("Revenue");
    await userEvent.click(screen.getByRole("button", { name: "Export Excel" }));
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeUrl).toHaveBeenCalledWith("blob:mock-xlsx");
    clickSpy.mockRestore();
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

  it("renders as-reported IS by default with unit note, custom badge, tag tooltip, filter, and mode toggle", async () => {
    const reported = {
      listingId: "XNAS:NVDA",
      cik: "0001045810",
      entityName: "NVIDIA Corp",
      mode: "A",
      statements: {
        IS: {
          kind: "IS",
          title: "Consolidated Statements of Income",
          unitNote: "$ in Millions",
          columns: [
            { label: "Jan 2024", endDate: "2024-01-28", span: "12M" },
            { label: "Jan 2025", endDate: "2025-01-26", span: "12M" },
          ],
          rows: [
            {
              key: "us-gaap_Revenues",
              label: "Revenue",
              tag: "us-gaap_Revenues",
              isCustom: false,
              isAbstract: false,
              isTotal: false,
              level: 0,
              values: [60922, 130497],
              display: ["60,922", "130,497"],
            },
            {
              key: "nvda_ComputeAndNetworkingRevenue",
              label: "Compute & Networking",
              tag: "nvda_ComputeAndNetworkingRevenue",
              isCustom: true,
              isAbstract: false,
              isTotal: false,
              level: 1,
              values: [47405, 116193],
              display: ["47,405", "116,193"],
            },
            {
              key: "us-gaap_NetIncomeLoss",
              label: "Net income",
              tag: "us-gaap_NetIncomeLoss",
              isCustom: false,
              isAbstract: false,
              isTotal: true,
              level: 0,
              values: [29760, 72880],
              display: ["29,760", "72,880"],
            },
          ],
        },
      },
      catalog: [
        { shortName: "Consolidated Statements of Income", longName: "Statement - Income", htmlFile: "R2.htm", menuCategory: "Statements", role: "", statementKind: "IS", isParenthetical: false },
        { shortName: "Segment Information (Details)", longName: "Details - Segments", htmlFile: "R15.htm", menuCategory: "Details", role: "", statementKind: "OTHER", isParenthetical: false },
      ],
      filings: [{ form: "10-K", filed: "2025-02-26", reportDate: "2025-01-26", accession: "0001-25-1" }],
      stale: false,
      reason: null,
    };

    const setOptions = vi.fn();
    mockFetch([
      ["GET /api/fundamentals/XNAS%3ANVDA/statements", reported],
      ...routes(),
    ]);
    render(
      <OptionsContext.Provider value={setOptions}>
        <Fa {...props({ view: "IS" })} />
      </OptionsContext.Provider>,
    );

    await screen.findByText("Compute & Networking");
    expect(screen.getByText(/\$ in Millions/)).toBeTruthy();
    expect(screen.getByText("custom")).toBeTruthy();
    expect(screen.getByText("Compute & Networking").closest("span")?.getAttribute("title")).toBe("nvda_ComputeAndNetworkingRevenue");

    const netRow = screen.getByText("Net income").closest("span");
    expect(netRow?.className).toContain("sec-row-total");

    await userEvent.type(screen.getByLabelText("Filter line items"), "compute");
    expect(screen.getByText("Compute & Networking")).toBeTruthy();
    expect(screen.queryByText("Revenue")).toBeNull();

    await userEvent.click(within(screen.getByRole("group", { name: "Mode" })).getByRole("button", { name: "Standard" }));
    expect(setOptions).toHaveBeenCalledWith({ mode: "std" });
  });

  it("renders NOTES searchable picker and loads a selected filing table", async () => {
    const reported = {
      listingId: "XNAS:NVDA",
      cik: "0001045810",
      entityName: "NVIDIA Corp",
      mode: "A",
      statements: {},
      catalog: [
        { shortName: "Income Statement", longName: "Statement - Income", htmlFile: "R2.htm", menuCategory: "Statements", role: "", statementKind: "IS", isParenthetical: false },
        { shortName: "Segment Information", longName: "Details - Segment Information", htmlFile: "R15.htm", menuCategory: "Details", role: "", statementKind: "OTHER", isParenthetical: false },
      ],
      filings: [{ form: "10-K", filed: "2025-02-26", reportDate: "2025-01-26", accession: "0001-25-1" }],
      stale: false,
      reason: null,
    };
    const r15Table = {
      listingId: "XNAS:NVDA",
      cik: "0001045810",
      accession: "0001-25-1",
      report: "R15.htm",
      entry: reported.catalog[1],
      statement: {
        kind: "OTHER",
        title: "Segment Information",
        unitNote: "$ in Millions",
        columns: [{ label: "Jan 2025", endDate: "2025-01-26", span: "12M" }],
        rows: [
          {
            key: "nvda_DataCenterRevenue",
            label: "Data Center",
            tag: "nvda_DataCenterRevenue",
            isCustom: true,
            isAbstract: false,
            isTotal: false,
            level: 0,
            values: [115186],
            display: ["115,186"],
          },
        ],
      },
      stale: false,
      reason: null,
    };

    mockFetch([
      ["GET /api/fundamentals/XNAS%3ANVDA/filing-table", r15Table],
      ["GET /api/fundamentals/XNAS%3ANVDA/statements", reported],
      ...routes(),
    ]);
    render(<Fa {...props({ view: "NOTES" })} />);

    const search = await screen.findByLabelText("Search filing reports");
    await userEvent.type(search, "segment");
    await userEvent.click(screen.getByRole("button", { name: /Segment Information/ }));
    await screen.findByText("Data Center");
    expect(screen.getByText("115,186")).toBeTruthy();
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
