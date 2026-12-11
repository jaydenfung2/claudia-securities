// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FilingsResponse, FundamentalsResponse } from "../api/fundamentals";
import { PlatformNetworkError } from "../platform";
import { deviceDataRoutes } from "./index";
import { installHarness, listing, uninstallHarness, type ExternalCall, type Harness } from "./testing";

let h: Harness;

async function get<T>(path: string): Promise<T> {
  for (const route of deviceDataRoutes) {
    const names: string[] = [];
    const re = new RegExp(`^${route.pattern.replace(/:(\w+)/g, (_m, n: string) => (names.push(n), "([^/]+)"))}$`);
    const m = re.exec(path);
    if (!m) continue;
    const params = Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1] as string)]));
    return (await route.handler({ path, params, query: new URLSearchParams() })) as T;
  }
  throw new Error(`no route for ${path}`);
}

type F = { start?: string; end: string; val: number; accn: string; fy: number; fp: string; form: string; filed: string };
const concept = (tag: string, units: Record<string, F[]>) => ({ cik: 123456, taxonomy: "us-gaap", tag, entityName: "Acme Corp", units });
const fact = (start: string | undefined, end: string, val: number, fy: number, fp: string, form: string, filed: string): F => ({
  ...(start ? { start } : {}), end, val, accn: `0001-${filed}`, fy, fp, form, filed,
});
const REVENUE = [
  fact("2023-01-01", "2023-12-31", 900, 2023, "FY", "10-K", "2024-02-10"),
  fact("2024-01-01", "2024-12-31", 1000, 2024, "FY", "10-K", "2025-02-10"),
];
let deiFacts: F[];
const SUBMISSIONS = {
  name: "ACME CORP", sic: "3674", sicDescription: "Semiconductors", fiscalYearEnd: "1231",
  filings: { recent: {
    accessionNumber: ["0001-2", "0001-1"], filingDate: ["2025-02-10", "2024-11-01"], reportDate: ["2024-12-31", "2024-09-30"],
    form: ["10-K", "10-Q"], primaryDocument: ["acme-20241231.htm", "acme-20240930.htm"], primaryDocDescription: ["10-K", "10-Q"],
  } },
};

function sec(call: ExternalCall): unknown {
  const p = call.url.pathname;
  if (p === "/submissions/CIK0000123456.json") return SUBMISSIONS;
  const m = /^\/api\/xbrl\/companyconcept\/CIK0000123456\/([^/]+)\/([^/]+)\.json$/.exec(p);
  if (m) {
    const [, tax, tag] = m;
    if (tax === "us-gaap" && tag === "RevenueFromContractWithCustomerExcludingAssessedTax") return concept(tag, { USD: REVENUE });
    if (tax === "dei" && tag === "EntityCommonStockSharesOutstanding") return concept(tag, { shares: deiFacts });
  }
  return { status: 404, body: "nope", contentType: "text/html" };
}
const calls = (part: string) => h.calls.filter((c) => c.pathAndQuery.includes(part));
const DAY = 24 * 3600 * 1000;

beforeEach(() => {
  h = installHarness();
  h.respond(sec);
  deiFacts = [fact(undefined, "2025-01-31", 95, 2024, "FY", "10-K", "2025-02-10")];
  for (const l of [
    listing({ listingId: "XNAS:ACME", cik: "0000123456" }),
    listing({ listingId: "XNAS:NOCIK" }),
    listing({ listingId: "XLON:VOD", currency: "GBX", cik: "0000999999" }),
  ]) h.listings.set(l.listingId, l);
});
afterEach(uninstallHarness);

describe("no data cases", () => {
  it("not_us for non-US exchanges, no_filer without a cik, 404 for unknown; no outside calls", async () => {
    for (const suffix of ["", "/filings"]) {
      expect(await get(`/api/fundamentals/XLON:VOD${suffix}`)).toMatchObject({ reason: "not_us", cik: null });
      expect(await get(`/api/fundamentals/XNAS:NOCIK${suffix}`)).toMatchObject({ reason: "no_filer", cik: null });
      await expect(get(`/api/fundamentals/XNAS:MISSING${suffix}`)).rejects.toMatchObject({ status: 404, code: "not_found" });
    }
    expect(h.calls).toHaveLength(0);
  });
});

describe("filings", () => {
  it("builds the list through sec-data, rechecks only after a day, and serves stale on failure", async () => {
    const body = await get<FilingsResponse>("/api/fundamentals/XNAS:ACME/filings");
    expect(body).toMatchObject({ entityName: "ACME CORP", industry: "Semiconductors", stale: false, reason: null });
    expect(body.filings[0]).toEqual({
      form: "10-K", filed: "2025-02-10", reportDate: "2024-12-31", accession: "0001-2", description: "10-K",
      url: "https://www.sec.gov/Archives/edgar/data/123456/00012/acme-20241231.htm",
    });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toMatchObject({ source: "sec-data", pathAndQuery: "/submissions/CIK0000123456.json" });

    h.clock.now = new Date(h.clock.now.getTime() + DAY - 60_000);
    await get("/api/fundamentals/XNAS:ACME/filings");
    expect(h.calls).toHaveLength(1);

    h.clock.now = new Date(h.clock.now.getTime() + 2 * 60_000);
    await get("/api/fundamentals/XNAS:ACME/filings");
    expect(h.calls).toHaveLength(2);

    h.clock.now = new Date(h.clock.now.getTime() + 2 * DAY);
    h.respond(() => new PlatformNetworkError());
    const stale = await get<FilingsResponse>("/api/fundamentals/XNAS:ACME/filings");
    expect(stale).toMatchObject({ stale: true, reason: "sec_error" });
    expect(stale.filings).toHaveLength(2);
  });

  it("answers an empty sec_error when nothing is stored", async () => {
    h.respond(() => ({ status: 500, body: "nope", contentType: null }));
    expect(await get("/api/fundamentals/XNAS:ACME/filings")).toMatchObject({ reason: "sec_error", filings: [], stale: false });
  });
});

describe("fundamentals", () => {
  it("builds once, restamps without rebuilding when no newer filing exists, rebuilds on a new one", async () => {
    const built = await get<FundamentalsResponse>("/api/fundamentals/XNAS:ACME");
    expect(built).toMatchObject({
      listingId: "XNAS:ACME", cik: "0000123456", entityName: "Acme Corp", currency: "USD", stale: false, reason: null,
      latestFiling: { form: "10-K", accession: "0001-2025-02-10" }, sharesOutstanding: { value: 95, asOf: "2025-01-31" },
    });
    expect(built.annual.map((p) => p.label)).toEqual(["FY2023", "FY2024"]);
    const conceptCalls = () => calls("/companyconcept/").length;
    const afterBuild = conceptCalls();
    expect(calls("/dei/").length).toBe(1);

    // Within a day: served from the device with no outside call.
    await get("/api/fundamentals/XNAS:ACME");
    expect(conceptCalls()).toBe(afterBuild);

    // After a day with no new filing: one dei check, no rebuild, builtAt restamped.
    h.clock.now = new Date(h.clock.now.getTime() + 25 * 3600 * 1000);
    const again = await get<FundamentalsResponse>("/api/fundamentals/XNAS:ACME");
    expect(conceptCalls()).toBe(afterBuild + 1);
    expect(again.builtAt).toBe(h.clock.now.toISOString());
    expect(again.annual).toEqual(built.annual);

    // A newer 10-Q appears: rebuild.
    h.clock.now = new Date(h.clock.now.getTime() + 25 * 3600 * 1000);
    deiFacts = [...deiFacts, fact(undefined, "2025-04-25", 96, 2025, "Q1", "10-Q", "2025-05-01")];
    const rebuilt = await get<FundamentalsResponse>("/api/fundamentals/XNAS:ACME");
    expect(rebuilt.latestFiling).toMatchObject({ form: "10-Q", accession: "0001-2025-05-01" });
    expect(conceptCalls()).toBeGreaterThan(afterBuild + 2);
  });

  it("serves the stored copy as stale with sec_error when SEC fails, empty sec_error otherwise", async () => {
    h.respond(() => new PlatformNetworkError());
    expect(await get("/api/fundamentals/XNAS:ACME")).toMatchObject({ reason: "sec_error", annual: [], stale: false });
    h.respond(sec);
    await get("/api/fundamentals/XNAS:ACME");
    h.clock.now = new Date(h.clock.now.getTime() + 2 * DAY);
    h.respond(() => new PlatformNetworkError());
    const stale = await get<FundamentalsResponse>("/api/fundamentals/XNAS:ACME");
    expect(stale).toMatchObject({ stale: true, reason: "sec_error" });
    expect(stale.annual).toHaveLength(2);
  });
});
