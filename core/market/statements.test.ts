// @vitest-environment node
import { describe, expect, it } from "vitest";
import { SecEdgar } from "./providers/sec";
import { ProviderError } from "./providers/types";
import {
  parseCellValue,
  parseFilingSummary,
  parseReportHtml,
  selectPrimaryStatements,
  stitchStatements,
} from "./statements";

const NVDA_SUMMARY_XML = `<?xml version="1.0" encoding="utf-8"?>
<FilingSummary>
  <MyReports>
    <Report instance="nvda-20250126.htm">
      <HtmlFileName>R1.htm</HtmlFileName>
      <LongName>0000001 - Document - Cover Page</LongName>
      <Role>http://www.nvidia.com/role/CoverPage</Role>
      <ShortName>Document and Entity Information</ShortName>
      <MenuCategory>Cover</MenuCategory>
    </Report>
    <Report instance="nvda-20250126.htm">
      <HtmlFileName>R2.htm</HtmlFileName>
      <LongName>0001001 - Statement - Consolidated Statements of Income</LongName>
      <Role>http://www.nvidia.com/role/ConsolidatedStatementsOfIncome</Role>
      <ShortName>Consolidated Statements of Income</ShortName>
      <MenuCategory>Statements</MenuCategory>
    </Report>
    <Report instance="nvda-20250126.htm">
      <HtmlFileName>R3.htm</HtmlFileName>
      <LongName>0001002 - Statement - Consolidated Statements of Comprehensive Income</LongName>
      <Role>http://www.nvidia.com/role/ConsolidatedStatementsOfComprehensiveIncome</Role>
      <ShortName>Consolidated Statements of Comprehensive Income</ShortName>
      <MenuCategory>Statements</MenuCategory>
    </Report>
    <Report instance="nvda-20250126.htm">
      <HtmlFileName>R4.htm</HtmlFileName>
      <LongName>0001003 - Statement - Consolidated Balance Sheets</LongName>
      <Role>http://www.nvidia.com/role/ConsolidatedBalanceSheets</Role>
      <ShortName>Consolidated Balance Sheets</ShortName>
      <MenuCategory>Statements</MenuCategory>
    </Report>
    <Report instance="nvda-20250126.htm">
      <HtmlFileName>R5.htm</HtmlFileName>
      <LongName>0001004 - Statement - Consolidated Balance Sheets (Parenthetical)</LongName>
      <Role>http://www.nvidia.com/role/ConsolidatedBalanceSheetsParenthetical</Role>
      <ShortName>Consolidated Balance Sheets (Parenthetical)</ShortName>
      <MenuCategory>Statements</MenuCategory>
    </Report>
    <Report instance="nvda-20250126.htm">
      <HtmlFileName>R6.htm</HtmlFileName>
      <LongName>0001005 - Statement - Consolidated Statements of Shareholders' Equity</LongName>
      <Role>http://www.nvidia.com/role/ConsolidatedStatementsOfShareholdersEquity</Role>
      <ShortName>Consolidated Statements of Shareholders&#39; Equity</ShortName>
      <MenuCategory>Statements</MenuCategory>
    </Report>
    <Report instance="nvda-20250126.htm">
      <HtmlFileName>R7.htm</HtmlFileName>
      <LongName>0001006 - Statement - Consolidated Statements of Cash Flows</LongName>
      <Role>http://www.nvidia.com/role/ConsolidatedStatementsOfCashFlows</Role>
      <ShortName>Consolidated Statements of Cash Flows</ShortName>
      <MenuCategory>Statements</MenuCategory>
    </Report>
    <Report instance="nvda-20250126.htm">
      <HtmlFileName>R15.htm</HtmlFileName>
      <LongName>0002015 - Disclosure - Segment Information (Details)</LongName>
      <Role>http://www.nvidia.com/role/SegmentInformationDetails</Role>
      <ShortName>Segment Information (Details) &amp; Revenue</ShortName>
      <MenuCategory>Details</MenuCategory>
    </Report>
    <Report>
      <ShortName>All Reports</ShortName>
    </Report>
  </MyReports>
</FilingSummary>`;

const NBSP_ENTITY = "&#" + "160;";

const NVDA_IS_2025_HTML = `<html><body>
<table class="report" border="0" cellspacing="2">
  <tr>
    <th class="tl" colspan="1" rowspan="2"><div><strong>Consolidated Statements of Income - USD ($)<br> shares in Millions, $ in Millions</strong></div></th>
    <th class="th" colspan="3">12 Months Ended</th>
  </tr>
  <tr>
    <th class="th"><div>Jan. 26, 2025</div></th>
    <th class="th"><div>Jan. 28, 2024</div></th>
    <th class="th"><div>Jan. 29, 2023</div></th>
  </tr>
  <tr class="re">
    <td class="pl"><a href="javascript:void(0);" onclick="top.Show.showAR( this, 'defref_us-gaap_Revenues', window );">Revenue</a></td>
    <td class="nump">$ 130,497<span></span></td>
    <td class="nump">$ 60,922<span></span></td>
    <td class="nump">$ 26,974<span></span></td>
  </tr>
  <tr class="ro">
    <td class="pl custom"><a href="javascript:void(0);" onclick="top.Show.showAR( this, 'defref_nvda_ComputeAndNetworkingRevenue', window );">${NBSP_ENTITY}${NBSP_ENTITY}Compute &amp; Networking [1]</a></td>
    <td class="nump">116,193 [1]<span></span></td>
    <td class="nump">47,405<span></span></td>
    <td class="nump">15,068<span></span></td>
  </tr>
  <tr class="re">
    <td class="pl"><a href="javascript:void(0);" onclick="top.Show.showAR( this, 'defref_us-gaap_CostOfRevenue', window );">Cost of revenue</a></td>
    <td class="nump">(32,639)<span></span></td>
    <td class="nump">(16,621)<span></span></td>
    <td class="nump">(11,618)<span></span></td>
  </tr>
  <tr class="reu">
    <td class="pl"><a href="javascript:void(0);" onclick="top.Show.showAR( this, 'defref_us-gaap_GrossProfit', window );">Gross profit</a></td>
    <td class="nump">97,858<span></span></td>
    <td class="nump">44,301<span></span></td>
    <td class="nump">15,356<span></span></td>
  </tr>
  <tr class="ro">
    <td class="pl"><a href="javascript:void(0);" onclick="top.Show.showAR( this, 'defref_us-gaap_OperatingExpensesAbstract', window );"><strong>Operating expenses</strong></a></td>
    <td class="text"><span></span></td>
    <td class="text"><span></span></td>
    <td class="text"><span></span></td>
  </tr>
  <tr class="re">
    <td class="pl"><a href="javascript:void(0);" onclick="top.Show.showAR( this, 'defref_us-gaap_ResearchAndDevelopmentExpense', window );">${NBSP_ENTITY}${NBSP_ENTITY}Research and development</a></td>
    <td class="nump">12,914<span></span></td>
    <td class="nump">8,675<span></span></td>
    <td class="nump">7,339<span></span></td>
  </tr>
  <tr class="ro">
    <td class="pl custom"><a href="javascript:void(0);" onclick="top.Show.showAR( this, 'defref_nvda_AcquisitionTerminationCost', window );">${NBSP_ENTITY}${NBSP_ENTITY}Acquisition termination cost</a></td>
    <td class="nump">&mdash;<span></span></td>
    <td class="nump">&mdash;<span></span></td>
    <td class="nump">1,353<span></span></td>
  </tr>
  <tr class="rou">
    <td class="pl"><a href="javascript:void(0);" onclick="top.Show.showAR( this, 'defref_us-gaap_NetIncomeLoss', window );">Net income</a></td>
    <td class="nump">72,880<span></span></td>
    <td class="nump">29,760<span></span></td>
    <td class="nump">4,368<span></span></td>
  </tr>
</table>
<table class="authRefData"><tr><td>Should be ignored</td></tr></table>
</body></html>`;

const NVDA_IS_2023_HTML = `<html><body>
<table class="report">
  <tr>
    <th class="tl" rowspan="2"><div><strong>Consolidated Statements of Income - USD ($)<br> $ in Millions</strong></div></th>
    <th class="th" colspan="3">12 Months Ended</th>
  </tr>
  <tr>
    <th class="th"><div>Jan. 29, 2023</div></th>
    <th class="th"><div>Jan. 30, 2022</div></th>
    <th class="th"><div>Jan. 31, 2021</div></th>
  </tr>
  <tr class="re">
    <td class="pl"><a onclick="top.Show.showAR( this, 'defref_us-gaap_Revenues', window );">Revenue</a></td>
    <td class="nump">26,900<span></span></td>
    <td class="nump">26,914<span></span></td>
    <td class="nump">16,675<span></span></td>
  </tr>
  <tr class="ro">
    <td class="pl custom"><a onclick="top.Show.showAR( this, 'defref_nvda_LegacyCryptoLine', window );">Legacy OEM &amp; Crypto revenue</a></td>
    <td class="nump">450<span></span></td>
    <td class="nump">550<span></span></td>
    <td class="nump">120<span></span></td>
  </tr>
  <tr class="reu">
    <td class="pl"><a onclick="top.Show.showAR( this, 'defref_us-gaap_GrossProfit', window );">Gross profit</a></td>
    <td class="nump">15,356<span></span></td>
    <td class="nump">17,475<span></span></td>
    <td class="nump">10,396<span></span></td>
  </tr>
  <tr class="rou">
    <td class="pl"><a onclick="top.Show.showAR( this, 'defref_us-gaap_NetIncomeLoss', window );">Net income</a></td>
    <td class="nump">4,368<span></span></td>
    <td class="nump">9,752<span></span></td>
    <td class="nump">4,332<span></span></td>
  </tr>
</table>
</body></html>`;

const NVDA_10Q_IS_HTML = `<html><body>
<table class="report">
  <tr>
    <th class="tl" rowspan="2"><div><strong>Condensed Consolidated Statements of Income - USD ($)<br> $ in Millions</strong></div></th>
    <th class="th" colspan="2">3 Months Ended</th>
    <th class="th" colspan="2">9 Months Ended</th>
  </tr>
  <tr>
    <th class="th"><div>Oct. 27, 2024</div></th>
    <th class="th"><div>Oct. 29, 2023</div></th>
    <th class="th"><div>Oct. 27, 2024</div></th>
    <th class="th"><div>Oct. 29, 2023</div></th>
  </tr>
  <tr class="re">
    <td class="pl"><a onclick="top.Show.showAR( this, 'defref_us-gaap_Revenues', window );">Revenue</a></td>
    <td class="nump">35,082</td>
    <td class="nump">18,120</td>
    <td class="nump">91,166</td>
    <td class="nump">38,819</td>
  </tr>
  <tr class="rou">
    <td class="pl"><a onclick="top.Show.showAR( this, 'defref_us-gaap_NetIncomeLoss', window );">Net income</a></td>
    <td class="nump">19,309</td>
    <td class="nump">9,243</td>
    <td class="nump">50,789</td>
    <td class="nump">17,475</td>
  </tr>
</table>
</body></html>`;

const NVDA_CF_DUP_TAG_HTML = `<html><body>
<table class="report">
  <tr>
    <th class="tl" rowspan="2"><div><strong>Consolidated Statements of Cash Flows - USD ($)<br> $ in Millions</strong></div></th>
    <th class="th" colspan="2">12 Months Ended</th>
  </tr>
  <tr>
    <th class="th"><div>Jan. 26, 2025</div></th>
    <th class="th"><div>Jan. 28, 2024</div></th>
  </tr>
  <tr class="re">
    <td class="pl"><a onclick="top.Show.showAR( this, 'defref_us-gaap_CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents', window );">Cash and cash equivalents at beginning of period</a></td>
    <td class="nump">7,280</td>
    <td class="nump">3,389</td>
  </tr>
  <tr class="reu">
    <td class="pl"><a onclick="top.Show.showAR( this, 'defref_us-gaap_CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents', window );">Cash and cash equivalents at end of period</a></td>
    <td class="nump">8,589</td>
    <td class="nump">7,280</td>
  </tr>
</table>
</body></html>`;

const TSM_IFRS_SUMMARY_XML = `<FilingSummary>
  <MyReports>
    <Report>
      <HtmlFileName>R2.htm</HtmlFileName>
      <LongName>0001001 - Statement - Consolidated Statements of Profit or Loss</LongName>
      <Role>http://www.tsmc.com/role/ConsolidatedStatementsOfProfitOrLoss</Role>
      <ShortName>Consolidated Statements of Profit or Loss</ShortName>
      <MenuCategory>Statements</MenuCategory>
    </Report>
    <Report>
      <HtmlFileName>R3.htm</HtmlFileName>
      <LongName>0001002 - Statement - Consolidated Statements of Financial Position</LongName>
      <Role>http://www.tsmc.com/role/ConsolidatedStatementsOfFinancialPosition</Role>
      <ShortName>Consolidated Statements of Financial Position</ShortName>
      <MenuCategory>Statements</MenuCategory>
    </Report>
    <Report>
      <HtmlFileName>R4.htm</HtmlFileName>
      <LongName>0001003 - Statement - Consolidated Statements of Changes in Equity</LongName>
      <Role>http://www.tsmc.com/role/ConsolidatedStatementsOfChangesInEquity</Role>
      <ShortName>Consolidated Statements of Changes in Equity</ShortName>
      <MenuCategory>Statements</MenuCategory>
    </Report>
    <Report>
      <HtmlFileName>R5.htm</HtmlFileName>
      <LongName>0001004 - Statement - Consolidated Statements of Cash Flows</LongName>
      <Role>http://www.tsmc.com/role/ConsolidatedStatementsOfCashFlows</Role>
      <ShortName>Consolidated Statements of Cash Flows</ShortName>
      <MenuCategory>Statements</MenuCategory>
    </Report>
  </MyReports>
</FilingSummary>`;

const TSM_IFRS_IS_HTML = `<html><body>
<table class="report">
  <tr>
    <th class="tl" rowspan="2"><div><strong>Consolidated Statements of Profit or Loss - NT$ ($)<br> NT$ in Millions</strong></div></th>
    <th class="th" colspan="2">12 Months Ended</th>
  </tr>
  <tr>
    <th class="th"><div>Dec. 31, 2024</div></th>
    <th class="th"><div>Dec. 31, 2023</div></th>
  </tr>
  <tr class="re">
    <td class="pl"><a onclick="top.Show.showAR( this, 'defref_ifrs-full_Revenue', window );">Net revenue</a></td>
    <td class="nump">NT$ 2,894,308</td>
    <td class="nump">2,161,736</td>
  </tr>
  <tr class="ro">
    <td class="pl custom"><a onclick="top.Show.showAR( this, 'defref_tsm_WaferFoundryGrossProfit', window );">Foundry margin adjustment</a></td>
    <td class="nump">(12,345)</td>
    <td class="nump">(8,910)</td>
  </tr>
  <tr class="reu">
    <td class="pl"><a onclick="top.Show.showAR( this, 'defref_ifrs-full_ProfitLoss', window );">Net income</a></td>
    <td class="nump">1,173,268</td>
    <td class="nump">838,498</td>
  </tr>
</table>
</body></html>`;

describe("parseFilingSummary", () => {
  it("classifies US GAAP 10-K statements and notes, skipping parenthetical and All Reports", () => {
    const catalog = parseFilingSummary(NVDA_SUMMARY_XML);
    expect(catalog.map((e) => e.htmlFile)).toEqual(["R1.htm", "R2.htm", "R3.htm", "R4.htm", "R5.htm", "R6.htm", "R7.htm", "R15.htm"]);
    expect(catalog.find((e) => e.htmlFile === "R5.htm")?.isParenthetical).toBe(true);
    expect(catalog.find((e) => e.htmlFile === "R15.htm")?.shortName).toBe("Segment Information (Details) & Revenue");
    expect(catalog.find((e) => e.htmlFile === "R6.htm")?.shortName).toBe("Consolidated Statements of Shareholders' Equity");

    const primary = selectPrimaryStatements(catalog);
    expect(primary.IS?.htmlFile).toBe("R2.htm");
    expect(primary.CI?.htmlFile).toBe("R3.htm");
    expect(primary.BS?.htmlFile).toBe("R4.htm");
    expect(primary.EQ?.htmlFile).toBe("R6.htm");
    expect(primary.CF?.htmlFile).toBe("R7.htm");
  });

  it("classifies IFRS 20-F statements", () => {
    const primary = selectPrimaryStatements(parseFilingSummary(TSM_IFRS_SUMMARY_XML));
    expect(primary.IS?.htmlFile).toBe("R2.htm");
    expect(primary.BS?.htmlFile).toBe("R3.htm");
    expect(primary.EQ?.htmlFile).toBe("R4.htm");
    expect(primary.CF?.htmlFile).toBe("R5.htm");
  });
});

describe("parseReportHtml & parseCellValue", () => {
  it("parses negative parentheses, footnote markers, entities, currency, and dashes", () => {
    expect(parseCellValue("(1,234)")).toEqual({ value: -1234, display: "(1,234)" });
    expect(parseCellValue("$ 130,497 [1]<span></span>")).toEqual({ value: 130497, display: "$ 130,497" });
    expect(parseCellValue("&mdash;")).toEqual({ value: null, display: "—" });
    expect(parseCellValue("NT$ 2,894,308")).toEqual({ value: 2894308, display: "NT$ 2,894,308" });
    expect(parseCellValue("")).toEqual({ value: null, display: "" });
  });

  it("parses NVDA US GAAP IS preserving custom tags, abstract/total flags, indent levels, and ignoring authRefData", () => {
    const stmt = parseReportHtml(NVDA_IS_2025_HTML);
    expect(stmt.kind).toBe("IS");
    expect(stmt.title).toBe("Consolidated Statements of Income");
    expect(stmt.unitNote).toContain("$ in Millions");
    expect(stmt.isIfrs).toBe(false);
    expect(stmt.columns.map((c) => c.endDate)).toEqual(["2025-01-26", "2024-01-28", "2023-01-29"]);

    const rev = stmt.rows.find((r) => r.tag === "us-gaap_Revenues")!;
    expect(rev.isCustom).toBe(false);
    expect(rev.values).toEqual([130497, 60922, 26974]);

    const compute = stmt.rows.find((r) => r.tag === "nvda_ComputeAndNetworkingRevenue")!;
    expect(compute.label).toBe("Compute & Networking");
    expect(compute.isCustom).toBe(true);
    expect(compute.level).toBe(1);
    expect(compute.values[0]).toBe(116193);

    const cost = stmt.rows.find((r) => r.tag === "us-gaap_CostOfRevenue")!;
    expect(cost.values[0]).toBe(-32639);

    const gross = stmt.rows.find((r) => r.tag === "us-gaap_GrossProfit")!;
    expect(gross.isTotal).toBe(true);

    const opexAbs = stmt.rows.find((r) => r.tag === "us-gaap_OperatingExpensesAbstract")!;
    expect(opexAbs.isAbstract).toBe(true);

    const acq = stmt.rows.find((r) => r.tag === "nvda_AcquisitionTerminationCost")!;
    expect(acq.isCustom).toBe(true);
    expect(acq.values).toEqual([null, null, 1353]);

    expect(stmt.rows.some((r) => r.label.includes("ignored"))).toBe(false);
  });

  it("parses multi-column 10-Q tables with 3M and 9M spans", () => {
    const stmt = parseReportHtml(NVDA_10Q_IS_HTML);
    expect(stmt.columns).toHaveLength(4);
    expect(stmt.columns[0]).toMatchObject({ span: "3M", endDate: "2024-10-27", label: "3M Oct 27, 2024" });
    expect(stmt.columns[2]).toMatchObject({ span: "9M", endDate: "2024-10-27", label: "9M Oct 27, 2024" });
  });

  it("parses IFRS 20-F statement with ifrs-full and custom tags", () => {
    const stmt = parseReportHtml(TSM_IFRS_IS_HTML);
    expect(stmt.isIfrs).toBe(true);
    expect(stmt.unitNote).toContain("NT$ in Millions");
    expect(stmt.rows[0]?.tag).toBe("ifrs-full_Revenue");
    expect(stmt.rows[0]?.values).toEqual([2894308, 2161736]);
    expect(stmt.rows[1]?.isCustom).toBe(true);
    expect(stmt.rows[1]?.values).toEqual([-12345, -8910]);
  });

  it("disambiguates duplicate tags on cash flow statements", () => {
    const stmt = parseReportHtml(NVDA_CF_DUP_TAG_HTML);
    expect(stmt.rows).toHaveLength(2);
    expect(stmt.rows[0]?.key).not.toBe(stmt.rows[1]?.key);
    expect(stmt.rows[0]?.values).toEqual([7280, 3389]);
    expect(stmt.rows[1]?.values).toEqual([8589, 7280]);
  });
});

describe("stitchStatements", () => {
  it("preserves newest order, lets newer restatement win, and keeps retired historical lines", () => {
    const is2025 = parseReportHtml(NVDA_IS_2025_HTML);
    const is2023 = parseReportHtml(NVDA_IS_2023_HTML);
    const stitched = stitchStatements(
      [
        { form: "10-K", filed: "2023-02-24", reportDate: "2023-01-29", accession: "0001-23-1", statements: { IS: is2023 } },
        { form: "10-K", filed: "2025-02-26", reportDate: "2025-01-26", accession: "0001-25-1", statements: { IS: is2025 } },
      ],
      "A",
    );
    const is = stitched.IS!;
    expect(is.columns.map((c) => c.endDate)).toEqual(["2021-01-31", "2022-01-30", "2023-01-29", "2024-01-28", "2025-01-26"]);

    // Newest filing's value wins on overlapping 2023-01-29 (26974 vs 26900).
    const rev = is.rows.find((r) => r.tag === "us-gaap_Revenues")!;
    expect(rev.values).toEqual([16675, 26914, 26974, 60922, 130497]);

    // Retired historical custom line from 2023 filing is preserved cleanly.
    const legacy = is.rows.find((r) => r.tag === "nvda_LegacyCryptoLine")!;
    expect(legacy).toBeTruthy();
    expect(legacy.values).toEqual([120, 550, null, null, null]);
    expect(is.rows.indexOf(legacy)).toBeGreaterThan(is.rows.indexOf(rev));
    expect(is.rows.indexOf(legacy)).toBeLessThan(is.rows.findIndex((r) => r.tag === "us-gaap_GrossProfit"));
  });

  it("selects standalone 3M columns when stitching 10-Q filings in Q mode", () => {
    const q = parseReportHtml(NVDA_10Q_IS_HTML);
    const stitched = stitchStatements(
      [{ form: "10-Q", filed: "2024-11-20", reportDate: "2024-10-27", accession: "0001-24-3", statements: { IS: q } }],
      "Q",
    );
    expect(stitched.IS?.columns.every((c) => c.span === "3M")).toBe(true);
    expect(stitched.IS?.columns.map((c) => c.endDate)).toEqual(["2023-10-29", "2024-10-27"]);
  });
});

describe("SecEdgar www archives helpers", () => {
  it("targets www.sec.gov without leading zeros in CIK and validates R*.htm filename", async () => {
    const seen: { url: string; ua: string | null }[] = [];
    const sec = new SecEdgar({
      userAgent: "Terminal test@example.com",
      fetch: (async (url: string, init?: RequestInit) => {
        seen.push({ url, ua: new Headers(init?.headers).get("User-Agent") });
        return new Response("<FilingSummary/>", { status: 200 });
      }) as unknown as typeof fetch,
    });

    const xml = await sec.filingSummary("0001045810", "0001045810-25-000023");
    expect(xml).toBe("<FilingSummary/>");
    expect(seen[0]?.url).toBe("https://www.sec.gov/Archives/edgar/data/1045810/000104581025000023/FilingSummary.xml");
    expect(seen[0]?.ua).toBe("Terminal test@example.com");

    await sec.filingReport("0001045810", "0001045810-25-000023", "R2.htm");
    expect(seen[1]?.url).toBe("https://www.sec.gov/Archives/edgar/data/1045810/000104581025000023/R2.htm");

    await expect(sec.filingReport("0001045810", "0001045810-25-000023", "../evil.htm")).rejects.toBeInstanceOf(ProviderError);
    await expect(sec.filingReport("0001045810", "0001045810-25-000023", "index.html")).rejects.toBeInstanceOf(ProviderError);
  });

  it("shares the MAX_IN_FLIGHT = 5 queue across wwwGetText requests", async () => {
    let active = 0;
    let peak = 0;
    const sec = new SecEdgar({
      userAgent: "UA",
      fetch: (async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return new Response("ok", { status: 200 });
      }) as unknown as typeof fetch,
    });
    await Promise.all(Array.from({ length: 12 }, (_, i) => sec.filingReport("0001045810", "0001045810-25-000023", `R${i + 1}.htm`)));
    expect(peak).toBe(5);
  });
});
