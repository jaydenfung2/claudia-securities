// @vitest-environment node
// Live check of the SEC EDGAR fundamentals routes against real data. Skipped unless SEC_LIVE=1.
// Run: SEC_LIVE=1 SEC_CONTACT_EMAIL=you@example.com npx vitest run core/api/fundamentals.live.test.ts
// Records every SEC response under scripts/sec-live/fixtures/ and writes scripts/sec-live/summary.json,
// including how long parsing and reducing take (the Workers free plan allows 10 ms of CPU a request).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FA_LINES, type FilingsResponse, type FundamentalsResponse } from "../../shared/api/fundamentals";
import { createApp } from "../../worker/index";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../worker/testing";
import { resetMarketDeps, setMarketDeps } from "../market/deps";
// @ts-expect-error plain .mjs with JSDoc, no declaration file
import { parseSecTickers } from "../../scripts/directory/lib.mjs";

const LIVE = process.env["SEC_LIVE"] === "1";
const EMAIL = process.env["SEC_CONTACT_EMAIL"] ?? "";
const OUT = join(process.cwd(), "scripts", "sec-live");
const FIX = join(OUT, "fixtures");

/** Tickers to check: big US filers, a bank, an ETF and a foreign filer (20-F). */
const TICKERS: [string, string][] = [
  ["XNAS", "AAPL"],
  ["XNAS", "NVDA"],
  ["XNYS", "JPM"],
  ["XNAS", "MSFT"],
  ["XNYS", "BRK.B"],
  ["ARCX", "SPY"],
  ["XNYS", "TSM"],
];

const fileName = (url: URL) => url.hostname + url.pathname.replace(/[^A-Za-z0-9.]+/g, "_");

describe.skipIf(!LIVE)("SEC EDGAR live", () => {
  it("builds fundamentals and filings from real SEC data", { timeout: 300_000 }, async () => {
    expect(EMAIL, "set SEC_CONTACT_EMAIL").toMatch(/@/);
    mkdirSync(FIX, { recursive: true });
    const ua = `Claudia Securities live check ${EMAIL}`;

    // SEC's ticker file gives the CIKs, exactly as the directory importer uses it.
    const tickRes = await fetch("https://www.sec.gov/files/company_tickers_exchange.json", { headers: { "User-Agent": ua } });
    expect(tickRes.status).toBe(200);
    const tickJson = await tickRes.json();
    const ciks = parseSecTickers(tickJson) as Map<string, string>;
    const key = (s: string) => s.toUpperCase().replace(/[./-]/g, "");

    const keys = await createKeys();
    const ctx = createFakeD1();
    seedUsers(ctx.raw);
    for (const [mic, sym] of TICKERS) {
      const cik = ciks.get(key(sym)) ?? null;
      ctx.raw
        .prepare("INSERT INTO security_directory (directory_id, symbol, exchange, name, asset_class, cik) VALUES (?, ?, ?, ?, 'equity', ?)")
        .run(`${mic}:${sym}`, sym, mic, sym, cik);
    }

    const recorded: { url: string; status: number; bytes: number; ms: number }[] = [];
    setMarketDeps({
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        const t0 = performance.now();
        const res = await fetch(url, init);
        const text = await res.text();
        recorded.push({ url: url.href, status: res.status, bytes: text.length, ms: Math.round(performance.now() - t0) });
        if (res.ok) writeFileSync(join(FIX, fileName(url)), text);
        return new Response(text, { status: res.status, headers: res.headers });
      }) as typeof fetch,
    });

    const app = createApp({ jwks: keys.jwks });
    const get = async (path: string) => {
      const headers = new Headers({ "Cf-Access-Jwt-Assertion": await keys.sign({}) });
      const t0 = performance.now();
      const res = await app.fetch(new Request(`https://pm.example.com${path}`, { headers }), makeEnv(ctx.d1));
      return { status: res.status, json: (await res.json()) as unknown, ms: Math.round(performance.now() - t0) };
    };

    const summary: Record<string, unknown> = {};
    try {
      for (const [mic, sym] of TICKERS) {
        const id = encodeURIComponent(`${mic}:${sym}`);
        const fil = await get(`/api/fundamentals/${id}/filings`);
        const fa = await get(`/api/fundamentals/${id}`);
        const again = await get(`/api/fundamentals/${id}`); // should be a cache hit
        const f = fa.json as FundamentalsResponse;
        const l = fil.json as FilingsResponse;
        const line = (p: FundamentalsResponse["annual"][number]) =>
          Object.fromEntries(["revenue", "netIncome", "epsDiluted", "totalAssets", "operatingCashFlow"].map((k) => [k, p.values[k as keyof typeof p.values] ?? null]));
        summary[sym] = {
          cik: ciks.get(key(sym)) ?? null,
          status: [fil.status, fa.status],
          wallMs: { filings: fil.ms, fundamentals: fa.ms, cachedRepeat: again.ms },
          reason: f.reason,
          entityName: f.entityName,
          currency: f.currency,
          taxonomy: f.taxonomy,
          tags: f.tags,
          missingLines: FA_LINES.filter((k) => !f.tags[k]),
          sharesOutstanding: f.sharesOutstanding,
          latestFiling: f.latestFiling,
          annual: f.annual.slice(-4).map((p) => ({ label: p.label, end: p.end, form: p.form, ...line(p) })),
          quarterly: f.quarterly.slice(-5).map((p) => ({ label: p.label, end: p.end, derived: p.derived ?? [], ...line(p) })),
          counts: { annual: f.annual.length, quarterly: f.quarterly.length },
          filings: { reason: l.reason, industry: l.industry, fiscalYearEnd: l.fiscalYearEnd, count: l.filings.length, first: l.filings.slice(0, 3) },
        };
      }
    } finally {
      resetMarketDeps();
    }

    // CPU estimate: parse every recorded concept and submissions file per company, the Worker's real work.
    const cpu: Record<string, { files: number; bytes: number; parseMs: number }> = {};
    for (const r of recorded) {
      const m = /CIK(\d{10})/.exec(r.url);
      if (!m || r.status !== 200) continue;
      const c = (cpu[m[1] as string] ??= { files: 0, bytes: 0, parseMs: 0 });
      const text = readFileSync(join(FIX, fileName(new URL(r.url))), "utf8");
      const t0 = performance.now();
      JSON.parse(text);
      c.parseMs += performance.now() - t0;
      c.files++;
      c.bytes += text.length;
    }
    summary["_parseCost"] = cpu;
    summary["_calls"] = recorded.length;
    summary["_failedCalls"] = recorded.filter((r) => r.status !== 200 && r.status !== 404);
    writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary, null, 2));
  });
});
