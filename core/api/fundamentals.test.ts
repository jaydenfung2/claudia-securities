// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FilingsResponse, FundamentalsResponse } from "../../shared/api/fundamentals";
import { createApp } from "../../worker/index";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../worker/testing";
import { createMemoryCache } from "../market/cache";
import { resetMarketDeps, setMarketDeps } from "../market/deps";

let keys: Awaited<ReturnType<typeof createKeys>>;
let ctx: ReturnType<typeof createFakeD1>;
let clock: Date;
let calls: { url: URL; headers: Headers }[];
let handler: (url: URL) => unknown;

const EMAIL = "view@example.com";

beforeEach(async () => {
  keys = await createKeys();
  ctx = createFakeD1();
  seedUsers(ctx.raw);
  ctx.raw.exec(`
    INSERT INTO security_directory (directory_id, symbol, exchange, name, asset_class, cik) VALUES
      ('XNAS:ACME', 'ACME', 'XNAS', 'Acme Corp', 'equity', '0000123456'),
      ('XNYS:FORE', 'FORE', 'XNYS', 'Foreign plc', 'equity', '0000654321'),
      ('XNAS:NOCIK', 'NOCIK', 'XNAS', 'No Cik Inc', 'equity', NULL),
      ('XLON:VOD', 'VOD', 'XLON', 'Vodafone', 'equity', NULL)`);
  clock = new Date("2026-12-10T10:00:00Z");
  calls = [];
  handler = defaultHandler;
  setMarketDeps({
    now: () => clock,
    cache: createMemoryCache(() => clock.getTime()),
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      calls.push({ url, headers: new Headers(init?.headers) });
      const out = handler(url);
      return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 });
    }) as typeof fetch,
  });
});
afterEach(() => resetMarketDeps());

async function get(path: string) {
  const app = createApp({ jwks: keys.jwks });
  const headers = new Headers({ "Cf-Access-Jwt-Assertion": await keys.sign({ email: EMAIL }) });
  const res = await app.fetch(new Request(`https://pm.example.com${path}`, { headers }), makeEnv(ctx.d1));
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) };
}

// ---------------------------------------------------------------- fixtures

type F = { start?: string; end: string; val: number; accn: string; fy: number; fp: string; form: string; filed: string };
const concept = (tag: string, units: Record<string, F[]>, name = "Acme Corp") => ({ cik: 123456, taxonomy: "us-gaap", tag, entityName: name, units });
const fact = (start: string | undefined, end: string, val: number, fy: number, fp: string, form: string, filed: string): F => ({
  ...(start ? { start } : {}), end, val, accn: `0001-${filed}`, fy, fp, form, filed,
});

const REVENUE = [
  fact("2023-01-01", "2023-12-31", 900, 2023, "FY", "10-K", "2024-02-10"),
  fact("2024-01-01", "2024-03-31", 200, 2024, "Q1", "10-Q", "2024-05-01"),
  fact("2024-04-01", "2024-06-30", 220, 2024, "Q2", "10-Q", "2024-08-01"),
  fact("2024-07-01", "2024-09-30", 240, 2024, "Q3", "10-Q", "2024-11-01"),
  fact("2024-01-01", "2024-09-30", 660, 2024, "Q3", "10-Q", "2024-11-01"),
  fact("2024-01-01", "2024-12-31", 1000, 2024, "FY", "10-K", "2025-02-10"),
  // FY2023 restated in the FY2024 10-K (latest filed wins) and a non-qualifying form.
  fact("2023-01-01", "2023-12-31", 910, 2024, "FY", "10-K", "2025-02-10"),
  fact("2023-01-01", "2023-12-31", 1, 2023, "FY", "8-K", "2025-03-01"),
];
const NET_INCOME = [
  fact("2024-01-01", "2024-12-31", 100, 2024, "FY", "10-K", "2025-02-10"),
  fact("2024-01-01", "2024-03-31", 20, 2024, "Q1", "10-Q", "2024-05-01"),
  fact("2024-04-01", "2024-06-30", 22, 2024, "Q2", "10-Q", "2024-08-01"),
  fact("2024-07-01", "2024-09-30", 24, 2024, "Q3", "10-Q", "2024-11-01"),
]; // no 9M fact: Q4 = FY - (Q1+Q2+Q3)
const ASSETS = [
  fact(undefined, "2023-12-31", 5000, 2023, "FY", "10-K", "2024-02-10"),
  fact(undefined, "2024-09-30", 5400, 2024, "Q3", "10-Q", "2024-11-01"),
  fact(undefined, "2024-12-31", 5600, 2024, "FY", "10-K", "2025-02-10"),
];

const SUBMISSIONS = {
  name: "ACME CORP",
  sic: "3674",
  sicDescription: "Semiconductors & Related Devices",
  fiscalYearEnd: "1231",
  filings: {
    recent: {
      accessionNumber: ["0001-3", "0001-2", "0001-1"],
      filingDate: ["2025-03-01", "2025-02-10", "2024-11-01"],
      reportDate: ["", "2024-12-31", "2024-09-30"],
      form: ["8-K", "10-K", "10-Q"],
      primaryDocument: ["a8k.htm", "acme-20241231.htm", "acme-20240930.htm"],
      primaryDocDescription: ["Current report", "10-K", "10-Q"],
    },
  },
};

function defaultHandler(url: URL): unknown {
  const p = url.pathname;
  if (p === "/submissions/CIK0000123456.json") return SUBMISSIONS;
  const m = /^\/api\/xbrl\/companyconcept\/CIK0000123456\/([^/]+)\/([^/]+)\.json$/.exec(p);
  if (m) {
    const [, tax, tag] = m;
    if (tax === "us-gaap" && tag === "RevenueFromContractWithCustomerExcludingAssessedTax") return concept(tag, { USD: REVENUE });
    if (tax === "us-gaap" && tag === "NetIncomeLoss") return concept(tag, { USD: NET_INCOME });
    if (tax === "us-gaap" && tag === "Assets") return concept(tag, { USD: ASSETS });
    if (tax === "dei" && tag === "EntityCommonStockSharesOutstanding") {
      return concept(tag, { shares: [fact(undefined, "2024-10-25", 90, 2024, "Q3", "10-Q", "2024-11-01"), fact(undefined, "2025-01-31", 95, 2024, "FY", "10-K", "2025-02-10")] });
    }
  }
  return new Response("<html>secret body</html>", { status: 404 });
}

const conceptCalls = () => calls.filter((c) => c.url.pathname.includes("/companyconcept/"));

// ---------------------------------------------------------------- tests

describe("fundamentals routes: no data cases", () => {
  it("not_us for non-US exchanges (both routes) and no_filer without a cik", async () => {
    for (const path of ["/api/fundamentals/XLON:VOD", "/api/fundamentals/XLON:VOD/filings"]) {
      const r = await get(path);
      expect(r.status).toBe(200);
      expect(r.json.reason).toBe("not_us");
      expect(r.json.cik).toBeNull();
    }
    for (const path of ["/api/fundamentals/XNAS:NOCIK", "/api/fundamentals/XNAS:NOCIK/filings"]) {
      expect((await get(path)).json.reason).toBe("no_filer");
    }
    expect((await get("/api/fundamentals/XNAS:MISSING")).status).toBe(404);
    expect(calls).toHaveLength(0);
  });
});

describe("GET /api/fundamentals/:listingId/filings", () => {
  it("parses submissions, builds URLs, sends the user's email, caches 24h and serves stale on failure", async () => {
    const r = await get("/api/fundamentals/XNAS:ACME/filings");
    const body = r.json as FilingsResponse;
    expect(body).toMatchObject({ listingId: "XNAS:ACME", cik: "0000123456", entityName: "ACME CORP", industry: "Semiconductors & Related Devices", sic: "3674", fiscalYearEnd: "1231", stale: false, reason: null });
    expect(body.filings.map((f) => f.form)).toEqual(["8-K", "10-K", "10-Q"]);
    expect(body.filings[1]).toEqual({
      form: "10-K", filed: "2025-02-10", reportDate: "2024-12-31", accession: "0001-2", description: "10-K",
      url: "https://www.sec.gov/Archives/edgar/data/123456/00012/acme-20241231.htm",
    });
    expect(body.filings[0]?.reportDate).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url.host).toBe("data.sec.gov");
    expect(calls[0]?.headers.get("User-Agent")).toContain(EMAIL);
    expect(calls[0]?.headers.get("Accept")).toBe("application/json");

    await get("/api/fundamentals/XNAS:ACME/filings");
    expect(calls).toHaveLength(1); // cached

    clock = new Date(clock.getTime() + 25 * 3600 * 1000);
    handler = () => new Response("nope", { status: 503 });
    const stale = (await get("/api/fundamentals/XNAS:ACME/filings")).json as FilingsResponse;
    expect(stale).toMatchObject({ stale: true, reason: "sec_error" });
    expect(stale.filings).toHaveLength(3);
  });

  it("returns an empty sec_error response when nothing is stored", async () => {
    handler = () => new Response("nope", { status: 500 });
    const r = await get("/api/fundamentals/XNAS:ACME/filings");
    expect(r.json).toMatchObject({ reason: "sec_error", filings: [], stale: false });
    expect(r.text).not.toContain("nope");
  });
});

describe("filings text", () => {
  it("decodes HTML entities and encodes the primary document per path segment", async () => {
    handler = () => ({
      name: "AT&amp;T &#39;Inc&#39;",
      sicDescription: "Semiconductors &amp; Related Devices &lt;x&gt; &quot;q&quot; &#38;amp;",
      filings: {
        recent: {
          accessionNumber: ["0001-1"], filingDate: ["2025-01-01"], reportDate: [""], form: ["4"],
          primaryDocument: ["xslF345X06/form 4.xml"], primaryDocDescription: ["Statement of &amp; changes"],
        },
      },
    });
    const body = (await get("/api/fundamentals/XNAS:ACME/filings")).json as FilingsResponse;
    expect(body.entityName).toBe("AT&T 'Inc'");
    expect(body.industry).toBe('Semiconductors & Related Devices <x> "q" &amp;');
    expect(body.filings[0]?.description).toBe("Statement of & changes");
    expect(body.filings[0]?.url).toBe("https://www.sec.gov/Archives/edgar/data/123456/00011/xslF345X06/form%204.xml");
  });
});

describe("GET /api/fundamentals/:listingId", () => {
  it("builds annual and quarterly periods from fixtures", async () => {
    const r = await get("/api/fundamentals/XNAS:ACME");
    const body = r.json as FundamentalsResponse;
    expect(body).toMatchObject({
      listingId: "XNAS:ACME", cik: "0000123456", entityName: "Acme Corp", currency: "USD", taxonomy: "us-gaap",
      stale: false, reason: null, builtAt: clock.toISOString(),
      latestFiling: { form: "10-K", filed: "2025-02-10", accession: "0001-2025-02-10" },
      sharesOutstanding: { value: 95, asOf: "2025-01-31" },
      tags: { revenue: "RevenueFromContractWithCustomerExcludingAssessedTax", netIncome: "NetIncomeLoss", totalAssets: "Assets" },
    });
    expect(body.annual.map((p) => p.label)).toEqual(["FY2023", "FY2024"]);
    // Restatement: FY2023 revenue is the later-filed 910, the 8-K fact is ignored.
    expect(body.annual[0]).toMatchObject({ fiscalYear: 2023, fiscalQuarter: null, start: "2023-01-01", end: "2023-12-31", values: { revenue: 910, totalAssets: 5000, netIncome: null } });
    expect(body.annual[1]?.values).toMatchObject({ revenue: 1000, netIncome: 100, totalAssets: 5600 });
    expect(body.quarterly.map((p) => p.label)).toEqual(["Q1 FY2024", "Q2 FY2024", "Q3 FY2024", "Q4 FY2024"]);
    expect(body.quarterly[2]?.values).toMatchObject({ revenue: 240, totalAssets: 5400 });
    const q4 = body.quarterly[3];
    expect(q4).toMatchObject({ fiscalQuarter: 4, end: "2024-12-31", values: { revenue: 340, netIncome: 34, totalAssets: 5600 } });
    expect([...(q4?.derived ?? [])].sort()).toEqual(["netIncome", "revenue"]);
    expect(conceptCalls().length).toBeLessThanOrEqual(45);
    expect(conceptCalls().every((c) => c.headers.get("User-Agent")?.includes(EMAIL))).toBe(true);
  });

  it("falls back to ifrs-full for a 20-F filer", async () => {
    ctx.raw.exec(`UPDATE security_directory SET cik = '0000654321' WHERE symbol = 'FORE'`);
    handler = (url) => {
      if (url.pathname === "/api/xbrl/companyconcept/CIK0000654321/dei/EntityCommonStockSharesOutstanding.json") {
        return { entityName: "Foreign plc", units: { shares: [{ ...fact(undefined, "2025-03-31", 50, 2024, "FY", "20-F", "2025-04-01"), accn: "9-1" }] } };
      }
      if (url.pathname.startsWith("/submissions/")) throw new Error("submissions must not be fetched");
      if (url.pathname === "/api/xbrl/companyconcept/CIK0000654321/ifrs-full/Revenue.json") {
        return { entityName: "Foreign plc", units: { EUR: [fact("2024-01-01", "2024-12-31", 700, 2024, "FY", "20-F", "2025-04-01"), fact("2023-01-01", "2023-12-31", 600, 2023, "FY", "20-F", "2024-04-01")] } };
      }
      return new Response("", { status: 404 });
    };
    const body = (await get("/api/fundamentals/XNYS:FORE")).json as FundamentalsResponse;
    expect(body).toMatchObject({ currency: "EUR", taxonomy: "ifrs-full", tags: { revenue: "Revenue" }, latestFiling: { form: "20-F", accession: "9-1" }, sharesOutstanding: { value: 50 } });
    expect(body.annual.map((p) => p.form)).toEqual(["20-F", "20-F"]);
    expect(body.annual.map((p) => p.values.revenue)).toEqual([600, 700]);
    expect(body.quarterly).toEqual([]);
  });

  it("serves a built copy under 24h old without any fetch", async () => {
    await get("/api/fundamentals/XNAS:ACME");
    calls.length = 0;
    clock = new Date(clock.getTime() + 23 * 3600 * 1000);
    const r = await get("/api/fundamentals/XNAS:ACME");
    expect(calls).toHaveLength(0);
    expect(r.json).toMatchObject({ stale: false, reason: null, annual: expect.any(Array) });
  });

  it("only re-stamps when the latest accession is unchanged", async () => {
    await get("/api/fundamentals/XNAS:ACME");
    calls.length = 0;
    clock = new Date(clock.getTime() + 30 * 3600 * 1000);
    const r = await get("/api/fundamentals/XNAS:ACME");
    expect(calls.map((c) => c.url.pathname)).toEqual(["/api/xbrl/companyconcept/CIK0000123456/dei/EntityCommonStockSharesOutstanding.json"]);
    expect(r.json.builtAt).toBe(clock.toISOString());
    expect(r.json.annual).toHaveLength(2);
    // The re-stamp was stored: another request right after costs nothing.
    calls.length = 0;
    await get("/api/fundamentals/XNAS:ACME");
    expect(calls).toHaveLength(0);
  });

  it("rebuilds when the dei concept shows a newer report, without fetching submissions", async () => {
    await get("/api/fundamentals/XNAS:ACME");
    calls.length = 0;
    clock = new Date(clock.getTime() + 30 * 3600 * 1000);
    const base = defaultHandler;
    handler = (url) =>
      url.pathname.endsWith("/dei/EntityCommonStockSharesOutstanding.json")
        ? concept("EntityCommonStockSharesOutstanding", {
            shares: [fact(undefined, "2025-01-31", 95, 2024, "FY", "10-K", "2025-02-10"), fact(undefined, "2026-11-01", 99, 2026, "Q3", "10-Q", "2026-12-09")],
          })
        : base(url);
    const r = await get("/api/fundamentals/XNAS:ACME");
    expect(r.json.latestFiling).toEqual({ form: "10-Q", filed: "2026-12-09", accession: "0001-2026-12-09" });
    expect(conceptCalls().length).toBeGreaterThan(1);
    expect(calls.some((c) => c.url.pathname.startsWith("/submissions/"))).toBe(false);
    expect(calls.filter((c) => c.url.pathname.includes("/dei/"))).toHaveLength(1);
  });

  it("falls back to submissions when dei is missing, finding a 10-K beyond the 200 newest filings", async () => {
    const n = 250;
    const sub = {
      name: "ACME CORP",
      filings: {
        recent: {
          accessionNumber: [...Array.from({ length: n }, (_, i) => `x-${i}`), "k-1"],
          filingDate: [...Array.from({ length: n }, () => "2025-06-01"), "2025-02-10"],
          reportDate: [...Array.from({ length: n }, () => ""), "2024-12-31"],
          form: [...Array.from({ length: n }, () => "424B2"), "10-K"],
          primaryDocument: [...Array.from({ length: n }, () => "a.htm"), "k.htm"],
          primaryDocDescription: [...Array.from({ length: n }, () => ""), ""],
        },
      },
    };
    const base = defaultHandler;
    handler = (url) =>
      url.pathname === "/submissions/CIK0000123456.json" ? sub : url.pathname.includes("/dei/") ? new Response("", { status: 404 }) : base(url);
    const body = (await get("/api/fundamentals/XNAS:ACME")).json as FundamentalsResponse;
    expect(body.reason).toBeNull();
    expect(body.latestFiling).toEqual({ form: "10-K", filed: "2025-02-10", accession: "k-1" });
    expect(body.annual.length).toBeGreaterThan(0);
    expect(body.sharesOutstanding).toBeNull();
    // The filings route still lists only the 200 newest.
    expect(((await get("/api/fundamentals/XNAS:ACME/filings")).json as FilingsResponse).filings).toHaveLength(200);
  });

  it("answers no_filer when neither dei nor submissions has a report filing", async () => {
    handler = (url) =>
      url.pathname.startsWith("/submissions/")
        ? { name: "X", filings: { recent: { accessionNumber: ["a"], filingDate: ["2025-01-01"], form: ["8-K"] } } }
        : new Response("", { status: 404 });
    expect((await get("/api/fundamentals/XNAS:ACME")).json.reason).toBe("no_filer");
  });

  it("serves the stored copy stale with sec_error when SEC fails, or an empty one", async () => {
    handler = () => new Response("down", { status: 503 });
    const none = await get("/api/fundamentals/XNAS:ACME");
    expect(none.json).toMatchObject({ reason: "sec_error", annual: [], quarterly: [], stale: false });

    handler = defaultHandler;
    await get("/api/fundamentals/XNAS:ACME");
    clock = new Date(clock.getTime() + 30 * 3600 * 1000);
    handler = () => new Response("down", { status: 503 });
    const stale = await get("/api/fundamentals/XNAS:ACME");
    expect(stale.json).toMatchObject({ reason: "sec_error", stale: true });
    expect(stale.json.annual).toHaveLength(2);
    expect(stale.text).not.toContain("down");
  });

  it("serves stale when a concept call fails mid-build", async () => {
    const base = defaultHandler;
    handler = (url) => (url.pathname.includes("/companyconcept/") ? new Response("", { status: 500 }) : base(url));
    const r = await get("/api/fundamentals/XNAS:ACME");
    expect(r.json).toMatchObject({ reason: "sec_error", annual: [] });
  });
});
