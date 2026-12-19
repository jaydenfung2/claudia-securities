// Layer 2 live external data-source contract tests.
// Uses the EXACT same hosts, headers, and same-host HTTPS redirect policy as desktop/src-tauri/src/native.rs
// so broken/blocked endpoints (e.g. cross-host redirects, 403 WAF blocks, or closed Polymarket markets)
// are caught BEFORE pushing or building the desktop app.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

function readDevVars() {
  const out = {};
  const file = join(root, ".dev.vars");
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m?.[1] && !line.trim().startsWith("#")) out[m[1]] = (m[2] ?? "").replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

const vars = { ...readDevVars(), ...process.env };
const contactEmail = vars.SEC_CONTACT_EMAIL || vars.DEV_USER_EMAIL || "jaydenfung1@gmail.com";

const EXTERNAL_BASES = {
  "sec-data": "https://data.sec.gov",
  "sec-www": "https://www.sec.gov",
  twelvedata: "https://api.twelvedata.com",
  nasdaqtrader: "https://www.nasdaqtrader.com",
  "polymarket-gamma": "https://gamma-api.polymarket.com",
  "polymarket-clob": "https://clob.polymarket.com",
  "polymarket-data": "https://data-api.polymarket.com",
  cboe: "https://cdn-api.cboe.com",
  "nasdaq-api": "https://api.nasdaq.com",
  "google-news": "https://news.google.com",
  treasury: "https://home.treasury.gov",
  fiscaldata: "https://api.fiscaldata.treasury.gov",
  fred: "https://api.stlouisfed.org",
};

/** Emulates native.rs external_get: fixed base, source headers, and same-host HTTPS-only redirects (max 3). */
async function nativeExternalGet(source, path) {
  const base = EXTERNAL_BASES[source];
  if (!base) throw new Error(`Unknown source ${source}`);
  const headers = {};
  if (source === "sec-data" || source === "sec-www") {
    headers["User-Agent"] = `Claudia Securities ${contactEmail}`;
  } else if (source === "cboe") {
    headers["Referer"] = "https://www.cboe.com/";
    headers["Accept"] = "application/json";
  } else if (source === "nasdaq-api") {
    headers["User-Agent"] = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    headers["Accept"] = "application/json";
  }

  let url = new URL(`${base}${path}`);
  for (let hop = 0; hop <= 3; hop++) {
    const res = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(15_000) });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error(`${source}${path} returned HTTP ${res.status} without Location`);
      const next = new URL(loc, url);
      if (next.protocol !== "https:" || next.hostname !== url.hostname) {
        throw new Error(`${source}${path} redirected cross-host (${url.hostname} -> ${next.hostname}), which native.rs blocks!`);
      }
      url = next;
      continue;
    }
    const body = await res.text();
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`${source}${path} returned HTTP ${res.status}: ${body.slice(0, 160)}`);
    }
    return { status: res.status, body };
  }
  throw new Error(`${source}${path} exceeded max same-host redirects`);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const checks = [
  {
    name: "POLY (Gamma trending + search open-market filter + CLOB history)",
    run: async () => {
      const trend = JSON.parse(
        (await nativeExternalGet("polymarket-gamma", "/events?active=true&closed=false&archived=false&limit=30&order=volume24hr&ascending=false")).body,
      );
      assert(Array.isArray(trend) && trend.length > 0, "Gamma trending returned no events");
      const search = JSON.parse(
        (await nativeExternalGet("polymarket-gamma", "/public-search?q=fed&limit_per_type=30&events_status=active")).body,
      );
      const events = search.events ?? [];
      assert(events.length > 0, "Gamma public-search for 'fed' returned no events");

      const now = Date.now();
      const decided = new Set(["resolved", "proposed", "disputed"]);
      let openCount = 0;
      let sampleToken = null;
      for (const ev of events) {
        if (ev.closed || ev.archived || ev.active === false) continue;
        const endMs = ev.endDate ? Date.parse(ev.endDate) : null;
        if (endMs && endMs <= now) continue;
        const openMarkets = (ev.markets ?? []).filter((m) => {
          if (m.closed || m.archived || m.active === false || m.acceptingOrders === false) return false;
          if (m.umaResolutionStatus && decided.has(String(m.umaResolutionStatus).toLowerCase())) return false;
          return true;
        });
        if (openMarkets.length === 0) continue;
        const probs = openMarkets.map((m) => {
          const arr = typeof m.outcomePrices === "string" ? JSON.parse(m.outcomePrices) : (m.outcomePrices ?? []);
          return Number(arr[0] ?? 0);
        });
        if (openMarkets.length === 1 && (probs[0] >= 0.995 || probs[0] <= 0.005)) continue;
        if (openMarkets.length > 1 && Math.max(...probs) >= 0.995) continue;
        openCount++;
        if (!sampleToken) {
          const toks = openMarkets[0].clobTokenIds;
          const parsedToks = typeof toks === "string" ? JSON.parse(toks) : toks;
          if (Array.isArray(parsedToks) && parsedToks[0]) sampleToken = String(parsedToks[0]);
        }
      }
      assert(openCount > 0, "No open undecided events remained after POLY filter");
      assert(sampleToken, "Could not extract a CLOB token ID from open Polymarket events");
      const hist = JSON.parse(
        (await nativeExternalGet("polymarket-data", `/v2/prices-history?tokenId=${encodeURIComponent(sampleToken)}&interval=1m`)).body,
      );
      assert(Array.isArray(hist.data), "Polymarket Data API v2 prices-history did not return a data array");
      return `${openCount} open 'fed' events, v2 history=${hist.data.length} pts`;
    },
  },
  {
    name: "OPTS (Cboe delayed options for NVDA stock + SPY ETF, zero cross-host redirects)",
    run: async () => {
      const nvda = JSON.parse((await nativeExternalGet("cboe", "/api/global/delayed_quotes/options/NVDA.json")).body);
      const nvdaOpts = nvda?.data?.options ?? [];
      assert(nvdaOpts.length > 100, `Cboe NVDA returned too few options (${nvdaOpts.length})`);
      assert(Number(nvda?.data?.current_price) > 0, "Cboe NVDA missing current_price");

      const spy = JSON.parse((await nativeExternalGet("cboe", "/api/global/delayed_quotes/options/SPY.json")).body);
      const spyOpts = spy?.data?.options ?? [];
      assert(spyOpts.length > 100, `Cboe SPY returned too few options (${spyOpts.length})`);

      // Also verify the actual Rust reqwest client if Cargo is installed on this machine.
      const cargoEnv = { ...process.env };
      if (process.platform === "win32" && process.env.USERPROFILE) {
        cargoEnv.PATH = `${join(process.env.USERPROFILE, ".cargo", "bin")};${cargoEnv.PATH ?? ""}`;
      }
      const cargoProbe = spawnSync("cargo", ["--version"], { env: cargoEnv, stdio: "ignore" });
      let rustNote = "rust skipped";
      if (!cargoProbe.error && cargoProbe.status === 0) {
        const r = spawnSync(
          "cargo",
          ["test", "--manifest-path", join(root, "desktop", "src-tauri", "Cargo.toml"), "--", "--ignored", "live_cboe_options_chain_via_reqwest"],
          { cwd: root, env: cargoEnv, encoding: "utf8" },
        );
        assert(!r.error && r.status === 0, `Rust reqwest live Cboe test failed:\n${r.stderr || r.stdout}`);
        rustNote = "Rust reqwest verified";
      }
      return `NVDA ${nvdaOpts.length} opts ($${nvda.data.current_price}), SPY ${spyOpts.length} opts (${rustNote})`;
    },
  },
  {
    name: "NEWS (Google News RSS feed)",
    run: async () => {
      const { body } = await nativeExternalGet("google-news", "/rss/search?q=NVDA+stock&hl=en-US&gl=US&ceid=US:en");
      const items = body.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
      assert(items.length >= 5, `Google News RSS returned only ${items.length} items`);
      assert(items[0].includes("<link>https://"), "First RSS item missing https link");
      return `${items.length} live headlines`;
    },
  },
  {
    name: "MACRO (US Treasury daily yield curve CSV + Fiscal Data debt)",
    run: async () => {
      const year = new Date().getUTCFullYear();
      let csv = "";
      for (const y of [year, year - 1]) {
        try {
          csv = (
            await nativeExternalGet(
              "treasury",
              `/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${y}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${y}&page&_format=csv`,
            )
          ).body;
          if (csv.includes("10 Yr")) break;
        } catch {
          // try previous year
        }
      }
      const lines = csv.split(/\r?\n/).filter((l) => l.trim() !== "");
      assert(lines.length > 2 && lines[0].includes("10 Yr"), "Treasury yield curve CSV invalid");

      const debt = JSON.parse(
        (await nativeExternalGet("fiscaldata", "/services/api/fiscal_service/v2/accounting/od/debt_to_penny?sort=-record_date&page%5Bsize%5D=1")).body,
      );
      const amt = Number(debt?.data?.[0]?.tot_pub_debt_out_amt);
      assert(Number.isFinite(amt) && amt > 1e12, "Fiscal Data debt_to_penny invalid");
      return `Treasury ${lines.length - 1} days, US debt=$${(amt / 1e12).toFixed(2)}T`;
    },
  },
  {
    name: "SEC EDGAR (ticker list + Apple CIK 0000320193 submissions)",
    run: async () => {
      const tickers = JSON.parse((await nativeExternalGet("sec-www", "/files/company_tickers_exchange.json")).body);
      assert(Array.isArray(tickers.data) && tickers.data.length > 3000, "SEC ticker list unexpectedly small");
      const aapl = JSON.parse((await nativeExternalGet("sec-data", "/submissions/CIK0000320193.json")).body);
      assert(aapl?.name && Array.isArray(aapl?.filings?.recent?.form), "SEC submissions payload missing recent forms");
      return `${tickers.data.length} tickers, ${aapl.name} (${aapl.filings.recent.form.length} recent filings)`;
    },
  },
  {
    name: "OPTIONAL: FRED API (only if FRED_API_KEY set)",
    run: async () => {
      const key = vars.FRED_API_KEY;
      if (!key) return "SKIPPED (FRED_API_KEY not set in .dev.vars)";
      const data = JSON.parse(
        (await nativeExternalGet("fred", `/fred/series/observations?series_id=FEDFUNDS&sort_order=desc&limit=2&file_type=json&api_key=${encodeURIComponent(key)}`)).body,
      );
      assert(Array.isArray(data.observations) && data.observations.length > 0, "FRED returned no observations");
      return `FEDFUNDS=${data.observations[0].value}% (${data.observations[0].date})`;
    },
  },
];

let failed = 0;
console.log("Running Layer 2 live external source contract checks (using native.rs rules)...\n");
for (const c of checks) {
  const t0 = Date.now();
  try {
    const summary = await c.run();
    console.log(`  PASS  ${c.name} (${Date.now() - t0}ms) -> ${summary}`);
  } catch (e) {
    failed++;
    console.error(`  FAIL  ${c.name} (${Date.now() - t0}ms)\n        ${e instanceof Error ? e.message : String(e)}`);
  }
}

if (failed > 0) {
  console.error(`\nverify:live FAILED (${failed}/${checks.length} failed).`);
  process.exit(1);
}
console.log(`\nverify:live PASSED (${checks.length}/${checks.length}).`);
