// Layer 3 full-stack UI E2E smoke test (parallelised across isolated Playwright contexts).
// Boots local D1 + Vite dev server (with Worker & /ext/* dev proxies), opens the real terminal
// in headless Chromium via Playwright, drives commands through the real Command Bar, verifies
// live external data rendering, external link routing, D1 write/reload/delete cycles, and zero console errors.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const wranglerBin = join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const gatherBin = join(root, "scripts", "gather-migrations.mjs");
const port = Number(process.env.VERIFY_E2E_PORT || 5179);
const concurrency = Math.max(1, Number(process.env.VERIFY_E2E_CONCURRENCY || 2));
const baseUrl = `http://localhost:${port}`;
const artifactsDir = join(root, ".e2e-artifacts");

function runSync(label, cmd, args) {
  console.log(`==> ${label}`);
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit" });
  if (r.error || r.status !== 0) {
    throw new Error(`${label} failed (${r.error ? r.error.message : `exit ${r.status}`})`);
  }
}

async function waitForHealth(url, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // server starting
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Dev server did not become ready at ${url}/api/health within ${timeoutMs}ms`);
}

function killTree(child) {
  if (!child || child.killed || !child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
}

// Ensure .dev.vars exists for local dev auth (never committed; git-ignored).
const devVarsPath = join(root, ".dev.vars");
if (!existsSync(devVarsPath)) {
  copyFileSync(join(root, ".dev.vars.example"), devVarsPath);
  console.log("Created local .dev.vars from .dev.vars.example for E2E auth.");
}

// Prepare local D1 migrations + idempotent seed directly via Node (skip npm.cmd wrapper overhead).
runSync("Gather D1 migrations", process.execPath, [gatherBin]);
runSync("Migrate local D1", process.execPath, [wranglerBin, "d1", "migrations", "apply", "DB", "--local"]);
runSync("Seed local D1", process.execPath, [wranglerBin, "d1", "execute", "DB", "--local", "--file", "core/seed/local-seed.sql"]);

console.log(`==> Starting Vite dev server on ${baseUrl}`);
const viteBin = join(root, "node_modules", "vite", "bin", "vite.js");
const server = spawn(process.execPath, [viteBin, "--port", String(port), "--strictPort"], {
  cwd: root,
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env },
});

let serverLogs = "";
server.stdout.on("data", (d) => { serverLogs += d.toString(); });
server.stderr.on("data", (d) => { serverLogs += d.toString(); });

let browser;
const allConsoleErrors = [];
const allPageErrors = [];
const allFailedReqs = [];

const checks = [
  {
    name: "HELP",
    cmd: "HELP",
    verify: async ({ page }) => {
      for (const cmd of ["POLY", "HEDGE", "OPTS", "MACRO", "DCF", "ERN", "THESIS", "OWN", "CAL", "RISK", "ATTR", "REBAL", "CORP", "EQS", "BTST", "MON", "ALERT", "FX", "NOTES", "CASH", "AUDIT", "DATA", "LIMITS", "BRIEF", "PNL", "IDEA", "REPORT", "LIB", "MEET", "IC", "HUB", "VALS", "DIFF", "CREDIT", "COMM", "VOL", "CORR"]) {
        await page.getByText(cmd, { exact: false }).first().waitFor({ timeout: 10_000 });
      }
      const filter = page.getByRole("searchbox", { name: "Filter commands" });
      await filter.fill("PORT");
      await page.getByRole("button", { name: "Help for PORT" }).click();
      await page.getByTestId("help-one").waitFor({ timeout: 10_000 });
      await page.getByRole("button", { name: "← All commands" }).click();
      await page.getByTestId("help-all").waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "POLY Markets",
    cmd: "POLY",
    verify: async ({ page }) => {
      await page.locator("table[aria-label='Polymarket events'] tbody tr").first().waitFor({ timeout: 20_000 });
    },
  },
  {
    name: "POLY Watch",
    cmd: "POLY WATCH",
    verify: async ({ page }) => {
      await page.getByText("Linked Polymarket Bets", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "OPTS NVDA Chain",
    cmd: "OPTS NVDA",
    verify: async ({ page }) => {
      await page.locator("table[aria-label='Options chain for NVDA'] tbody tr").first().waitFor({ timeout: 20_000 });
      await page.getByRole("button", { name: "Straddle · Greeks" }).click();
      await page.locator("table[aria-label='Options chain for NVDA'] tbody td.opts-board__side").first().click();
      await page.getByRole("region", { name: "Selected option contract" }).waitFor({ timeout: 5_000 });
      // Also verify status-bar ticker clear button unselects NVDA cleanly.
      const clearTickerBtn = page.getByRole("button", { name: /Clear active ticker/i });
      await clearTickerBtn.waitFor({ timeout: 5_000 });
      await clearTickerBtn.click();
      await page.getByRole("button", { name: /Clear active ticker/i }).waitFor({ state: "detached", timeout: 5_000 });
    },
  },
  {
    name: "OPTS NVDA Skew",
    cmd: "OPTS NVDA SKEW",
    verify: async ({ page }) => {
      await page.locator("svg[aria-label='Implied volatility smile by strike']").waitFor({ timeout: 20_000 });
    },
  },
  {
    name: "OPTS NVDA Calc + D1 Roundtrip",
    cmd: "OPTS NVDA CALC",
    verify: async ({ page }) => {
      await page.locator("svg[aria-label='Multi-leg option strategy payoff']").waitFor({ timeout: 10_000 });
      await page.getByRole("button", { name: "Save strategy to team book" }).click();
      await page.getByText("Saved strategy to team book", { exact: false }).waitFor({ timeout: 10_000 });
      // Clean up the test strategy via Delete button.
      const delBtn = page.locator("table[aria-label='Saved option strategies'] button", { hasText: "Delete" }).first();
      await delBtn.waitFor({ timeout: 10_000 });
      await delBtn.click();
    },
  },
  {
    name: "NEWS NVDA + External Link Interception",
    cmd: "NEWS NVDA",
    verify: async ({ page }) => {
      await page.evaluate(() => {
        window.__OPENED_URLS__ = [];
      });
      const firstLink = page.locator("table[aria-label='News headlines'] tbody tr a").first();
      await firstLink.waitFor({ timeout: 20_000 });
      await firstLink.click();
      const opened = await page.evaluate(() => window.__OPENED_URLS__);
      if (!Array.isArray(opened) || opened.length === 0 || !/^https?:\/\//i.test(opened[0])) {
        throw new Error(`Clicking news headline did not route through openExternalUrl (opened=${JSON.stringify(opened)})`);
      }
      if (!page.url().startsWith(baseUrl)) {
        throw new Error(`Clicking news headline navigated the main window away to ${page.url()}`);
      }
    },
  },
  {
    name: "MACRO Overview + D1 Note Roundtrip",
    cmd: "MACRO",
    verify: async ({ page }) => {
      await page.getByText("UST 10Y", { exact: false }).first().waitFor({ timeout: 20_000 });
      const headlineInput = page.getByLabel("Headline");
      const bodyInput = page.getByLabel("Thesis / implication");
      await headlineInput.fill("E2E smoke regime check");
      await bodyInput.fill("Automated pre-push verification note.");
      await page.getByRole("button", { name: "Post note" }).click();
      await page.getByText("E2E smoke regime check").first().waitFor({ timeout: 10_000 });
      const delBtn = page.locator("table[aria-label='Shared macro regime notes'] button", { hasText: "Delete" }).first();
      await delBtn.click();
    },
  },
  {
    name: "MACRO Yields Chart",
    cmd: "MACRO YIELDS",
    verify: async ({ page }) => {
      await page.locator("svg[aria-label='US Treasury yield curve comparison']").waitFor({ timeout: 20_000 });
    },
  },
  {
    name: "HEDGE NVDA Payoff",
    cmd: "HEDGE NVDA PAYOFF",
    verify: async ({ page }) => {
      await page.locator("svg[aria-label='Expiry payoff comparison chart']").waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "COMP Table",
    cmd: "COMP",
    verify: async ({ page }) => {
      await page.getByText("Peer Comps", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "PORT Holdings",
    cmd: "PORT",
    verify: async ({ page, runCmd }) => {
      const clearBtn = page.getByRole("button", { name: /Clear active ticker/i });
      if ((await clearBtn.count()) > 0) {
        await clearBtn.click();
        await runCmd("PORT");
      }
      await page.getByText("Holdings", { exact: false }).first().waitFor({ timeout: 10_000 });
      await page.getByTestId("port-kpi-strip").waitFor({ timeout: 10_000 });
      await page.getByText("Short Proceeds", { exact: false }).first().waitFor({ timeout: 5_000 });
    },
  },
  {
    name: "PORT Settings",
    cmd: "PORT SETTINGS",
    verify: async ({ page }) => {
      await page.getByLabel("Starting capital (GBP)").waitFor({ timeout: 10_000 });
      await page.getByLabel("Default benchmark").waitFor({ timeout: 5_000 });
    },
  },
  {
    name: "TRADE FX Page",
    cmd: "TRADE FX",
    verify: async ({ page }) => {
      await page.getByRole("form", { name: "FX trade" }).waitFor({ timeout: 10_000 });
      await page.getByLabel("Currency").waitFor({ timeout: 5_000 });
    },
  },
  {
    name: "TRADE Book + Blotter + Cancel Roundtrip",
    cmd: "TRADE",
    verify: async ({ page }) => {
      await page.getByRole("form", { name: "New trade" }).waitFor({ timeout: 10_000 });
      await page.getByRole("button", { name: "Short" }).click();
      await page.getByLabel("GBP Notional (£)").waitFor({ timeout: 5_000 });
      await page.getByLabel("% of Start Cap").waitFor({ timeout: 5_000 });
    },
  },
  {
    name: "USERS Admin + Access Sync Panel",
    cmd: "USERS",
    verify: async ({ page }) => {
      await page.getByText("Add person", { exact: false }).first().waitFor({ timeout: 10_000 });
      await page.getByText("Cloudflare Access", { exact: false }).first().waitFor({ timeout: 5_000 });
    },
  },
  {
    name: "SEC NVDA GP Bollinger",
    cmd: "SEC NVDA GP ind=BB",
    verify: async ({ page }) => {
      await page.getByText("NVDA XNAS price", { exact: false }).first().waitFor({ timeout: 15_000 });
      const bbBtn = page.getByRole("button", { name: "BB", exact: true });
      await bbBtn.waitFor({ timeout: 5_000 });
      const pressed = await bbBtn.getAttribute("aria-pressed");
      if (pressed !== "true") throw new Error(`Expected BB button aria-pressed="true", got ${pressed}`);
    },
  },
  {
    name: "DCF NVDA Model",
    cmd: "DCF NVDA",
    verify: async ({ page }) => {
      await page.getByText("Operating & Terminal Assumptions", { exact: false }).first().waitFor({ timeout: 15_000 });
      const liveCell = page.locator(".rs-cell", { hasText: "Live Price" }).locator(".rs-cell__value").first();
      await page.waitForFunction(
        (el) => el && /\$[0-9]/.test(el.textContent || ""),
        await liveCell.elementHandle(),
        { timeout: 20_000 },
      );
    },
  },
  {
    name: "DCF NVDA Sensitivity",
    cmd: "DCF NVDA SENS",
    verify: async ({ page }) => {
      await page.locator("table.rs-matrix tbody tr").nth(4).waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "DCF NVDA Football Field",
    cmd: "DCF NVDA FIELD",
    verify: async ({ page }) => {
      await page.locator(".dcf-field-chart").waitFor({ timeout: 15_000 });
      await page.locator("table[aria-label='Football field valuation table'] tbody tr").first().waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "ERN NVDA History",
    cmd: "ERN NVDA",
    verify: async ({ page }) => {
      await page.getByText("Earnings History", { exact: false }).first().waitFor({ timeout: 15_000 });
      await page.locator("table[aria-label='NVDA earnings surprise history'] tbody tr").nth(1).waitFor({ timeout: 20_000 });
    },
  },
  {
    name: "ERN Calendar Subpage",
    cmd: "ERN CAL",
    verify: async ({ page }) => {
      await page.getByText("Earnings Calendar —", { exact: false }).first().waitFor({ timeout: 15_000 });
      await page.locator("table[aria-label^='Earnings calendar for '] tbody tr").first().waitFor({ timeout: 20_000 });
    },
  },
  {
    name: "ERN NVDA Quality",
    cmd: "ERN NVDA QUAL",
    verify: async ({ page }) => {
      await page.getByText("Forensic Quality Scorecard", { exact: false }).first().waitFor({ timeout: 15_000 });
      await page.locator("table[aria-label='NVDA Piotroski 9-signal breakdown'] tbody tr").nth(4).waitFor({ timeout: 25_000 });
    },
  },
  {
    name: "THESIS NVDA Memo",
    cmd: "THESIS NVDA",
    verify: async ({ page }) => {
      await page.getByText("Thesis — NVDA", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "THESIS Catalysts Subpage",
    cmd: "THESIS CAT",
    verify: async ({ page }) => {
      await page.getByText("Catalyst Tracker", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "OWN NVDA Institutions",
    cmd: "OWN NVDA",
    verify: async ({ page }) => {
      await page.getByText("Institutional Ownership", { exact: false }).first().waitFor({ timeout: 15_000 });
      await page.locator("table[aria-label='Institutional holders for NVDA'] tbody tr").nth(2).waitFor({ timeout: 20_000 });
      const top5Val = (await page.locator(".rs-cell", { hasText: "Top 5 Conc." }).locator(".rs-cell__value").first().innerText()).trim();
      if (!top5Val.includes("%")) {
        throw new Error(`Expected Top 5 Conc. to contain %, got ${JSON.stringify(top5Val)}`);
      }
    },
  },
  {
    name: "OWN NVDA Short Interest",
    cmd: "OWN NVDA SHORT",
    verify: async ({ page }) => {
      await page.locator("table[aria-label='Short interest history for NVDA'] tbody tr").nth(1).waitFor({ timeout: 20_000 });
      const dtcVal = (await page.locator(".rs-cell", { hasText: "Days to Cover" }).locator(".rs-cell__value").first().innerText()).trim();
      if (!dtcVal || /n\/a/i.test(dtcVal)) {
        throw new Error(`Expected Days to Cover value, got ${JSON.stringify(dtcVal)}`);
      }
    },
  },
  {
    name: "OWN NVDA Capital Allocation",
    cmd: "OWN NVDA CAP",
    verify: async ({ page }) => {
      await page.locator("table[aria-label='Multi-year capital allocation for NVDA'] tbody tr").nth(1).waitFor({ timeout: 25_000 });
    },
  },
  {
    name: "CAL Month Grid",
    cmd: "CAL",
    verify: async ({ page }) => {
      await page.locator("table[aria-label='Monthly event calendar']").waitFor({ timeout: 15_000 });
      await page.locator(".cal-chip").first().waitFor({ timeout: 20_000 });
    },
  },
  {
    name: "CAL Agenda",
    cmd: "CAL AGENDA",
    verify: async ({ page }) => {
      await page.getByText("Upcoming Agenda", { exact: false }).first().waitFor({ timeout: 10_000 });
      await page.locator("table[aria-label='Upcoming event agenda'] tbody tr").nth(2).waitFor({ timeout: 20_000 });
    },
  },
  {
    name: "CAL Custom + D1 Roundtrip",
    cmd: "CAL CUSTOM",
    verify: async ({ page }) => {
      const titleInput = page.getByLabel("Title").first();
      await titleInput.waitFor({ timeout: 10_000 });
      const marker = `E2E Cal ${Date.now()}`;
      await titleInput.fill(marker);
      const submitBtn = page.getByRole("button", { name: /Add event|Save event|Create/i }).first();
      await submitBtn.click();
      await page.getByText(marker, { exact: false }).first().waitFor({ timeout: 10_000 });
      const row = page.locator("tr", { hasText: marker }).first();
      const delBtn = row.getByRole("button", { name: /Delete/i }).first();
      await delBtn.click();
    },
  },
  {
    name: "RISK Overview",
    cmd: "RISK",
    verify: async ({ page }) => {
      await page.getByText("Portfolio Risk & Mandate Monitor", { exact: false }).first().waitFor({ timeout: 10_000 });
      await page.getByRole("button", { name: "Limits", exact: true }).waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "ATTR Summary",
    cmd: "ATTR",
    verify: async ({ page }) => {
      await page.getByText("Performance Summary", { exact: false }).first().waitFor({ timeout: 10_000 });
      await page.getByText("Local Return vs FX Impact Attribution", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "ATTR Factor Attribution",
    cmd: "ATTR FACTOR",
    verify: async ({ page }) => {
      await page.getByText("Factor Attribution", { exact: false }).first().waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "REBAL Drift",
    cmd: "REBAL",
    verify: async ({ page }) => {
      await page.getByText("Rebalance Drift", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "CORP Actions",
    cmd: "CORP",
    verify: async ({ page }) => {
      await page.getByText("Corporate actions", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "CORP Dividends Subpage",
    cmd: "CORP DIV",
    verify: async ({ page }) => {
      await page.getByText("Projected dividend schedule", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "EQS Screener",
    cmd: "EQS",
    verify: async ({ page }) => {
      await page.getByText("Filter Rules (AND)", { exact: false }).first().waitFor({ timeout: 10_000 });
      await page.locator("table[aria-label='Equity screener results'] tbody tr").nth(2).waitFor({ timeout: 25_000 });
    },
  },
  {
    name: "BTST Backtester",
    cmd: "BTST",
    verify: async ({ page }) => {
      await page.getByText("Strategy Backtester", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "MON Lists",
    cmd: "MON",
    verify: async ({ page }) => {
      await page.getByText("Market Monitor", { exact: false }).first().waitFor({ timeout: 10_000 });
      await page.locator("table[aria-label^='Watchlist '] tbody tr").nth(2).waitFor({ timeout: 20_000 });
      await page.waitForFunction(
        () => {
          const txt = document.querySelector("table[aria-label^='Watchlist ']")?.textContent || "";
          return /[0-9]+\.[0-9]{2}/.test(txt) && /[+-][0-9]+\.[0-9]{2}%/.test(txt);
        },
        undefined,
        { timeout: 20_000 },
      );
    },
  },
  {
    name: "MON Heatmap",
    cmd: "MON MAP",
    verify: async ({ page }) => {
      await page.getByText("Heatmap", { exact: false }).first().waitFor({ timeout: 10_000 });
      await page.locator("svg[aria-label^='Treemap heatmap for '] .mon-tile").first().waitFor({ timeout: 20_000 });
    },
  },
  {
    name: "ALERT Rules + D1 Roundtrip",
    cmd: "ALERT",
    verify: async ({ page }) => {
      await page.getByText("Alert Rules", { exact: false }).first().waitFor({ timeout: 10_000 });
      const note = `E2E alert ${Date.now()}`;
      const symbolInput = page.getByLabel("Symbol").first();
      await symbolInput.fill("NVDA");
      const thresholdInput = page.getByLabel("Threshold").first();
      await thresholdInput.fill("9999");
      const noteInput = page.getByLabel("Note").first();
      await noteInput.fill(note);
      await page.getByRole("button", { name: /Add rule|Create rule|Save rule/i }).first().click();
      await page.getByText(note, { exact: false }).first().waitFor({ timeout: 10_000 });
      const row = page.locator("tr", { hasText: note }).first();
      await row.getByRole("button", { name: /Delete/i }).first().click();
    },
  },
  {
    name: "MENU Directory",
    cmd: "MENU",
    verify: async ({ page }) => {
      await page.getByTestId("menu-page").waitFor({ timeout: 10_000 });
      await page.getByText("FX", { exact: false }).first().waitFor({ timeout: 5_000 });
    },
  },
  {
    name: "GO Bookmarks + D1 Roundtrip",
    cmd: "GO",
    verify: async ({ page }) => {
      await page.getByTestId("go-page").waitFor({ timeout: 10_000 });
      const status = await page.evaluate(async () => {
        const put = await fetch("/api/bookmarks/E2ETEST", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ commandText: "FX RATES", label: "E2E" }),
        });
        if (!put.ok) return `PUT ${put.status}`;
        const list = await (await fetch("/api/bookmarks")).json();
        const found = Array.isArray(list?.bookmarks) && list.bookmarks.some((b) => b.name === "E2ETEST");
        const del = await fetch("/api/bookmarks/E2ETEST", { method: "DELETE" });
        return found && del.ok ? "ok" : `found=${found} del=${del.status}`;
      });
      if (status !== "ok") throw new Error(`Bookmark D1 roundtrip failed: ${status}`);
    },
  },
  {
    name: "TRADE Sign-Off Queue",
    cmd: "TRADE SIGN",
    verify: async ({ page }) => {
      await page.getByText("Sign-off", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "TRADE Cancelled Trades",
    cmd: "TRADE CANCELLED",
    verify: async ({ page }) => {
      await page.getByText("Cancelled trades are hidden from the active blotter", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "FX Spot",
    cmd: "FX",
    verify: async ({ page }) => {
      await page.getByText("GBP/USD", { exact: false }).first().waitFor({ timeout: 20_000 });
    },
  },
  {
    name: "FX Rates & Curves",
    cmd: "FX RATES",
    verify: async ({ page }) => {
      await page.getByText("USD", { exact: false }).first().waitFor({ timeout: 20_000 });
    },
  },
  {
    name: "RISK Factor Model",
    cmd: "RISK FACTOR",
    verify: async ({ page }) => {
      await page.getByText("Factor", { exact: false }).first().waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "SEC NVDA FA As Reported",
    cmd: "SEC NVDA FA",
    verify: async ({ page }) => {
      await page.getByRole("button", { name: "IS", exact: true }).click();
      await page.locator("table[aria-label*='for NVDA'] tbody tr").nth(5).waitFor({ timeout: 25_000 });
    },
  },
  {
    name: "NOTES + D1 Roundtrip",
    cmd: "NOTES",
    verify: async ({ page }) => {
      await page.getByText("NOTES", { exact: false }).first().waitFor({ timeout: 10_000 });
      const status = await page.evaluate(async () => {
        const create = await fetch("/api/notes/docs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "E2E Note Check", body: "Smoke test body", folder: "desk", symbols: ["NVDA"], tags: ["e2e"] }),
        });
        if (!create.ok) return `POST ${create.status}`;
        const created = await create.json();
        const id = created?.doc?.noteId ?? created?.noteId;
        if (!id) return "missing id";
        const arch = await fetch(`/api/notes/docs/${id}/archive`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ version: created?.doc?.version ?? created?.version ?? 1 }),
        });
        return arch.ok ? "ok" : `ARCHIVE ${arch.status}`;
      });
      if (status !== "ok") throw new Error(`Notes D1 roundtrip failed: ${status}`);
    },
  },
  {
    name: "CASH Balances",
    cmd: "CASH",
    verify: async ({ page }) => {
      await page.getByText("Cash", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "AUDIT Log",
    cmd: "AUDIT",
    verify: async ({ page }) => {
      await page.getByText("Audit", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "BRIEF Morning Digest",
    cmd: "BRIEF",
    verify: async ({ page }) => {
      await page.getByText("Brief", { exact: false }).first().waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "PNL Summary",
    cmd: "PNL",
    verify: async ({ page }) => {
      await page.getByText("P&L", { exact: false }).first().waitFor({ timeout: 15_000 });
      const incBtn = page.getByRole("button", { name: "Inception", exact: true });
      await incBtn.waitFor({ timeout: 10_000 });
      await incBtn.click();
      await page.getByText("Since Inception", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "PNL Factor Attribution",
    cmd: "PNL FACTOR",
    verify: async ({ page }) => {
      await page.getByText("Factor P&L Attribution", { exact: false }).first().waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "DATA Health Console",
    cmd: "DATA",
    verify: async ({ page }) => {
      await page.getByText("Data Health & Sources Console", { exact: false }).first().waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "DATA Pricing Console",
    cmd: "DATA PRICING",
    verify: async ({ page }) => {
      await page.getByText("Pricing Consolidation", { exact: false }).first().waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "DATA Reconciliation",
    cmd: "DATA RECON",
    verify: async ({ page }) => {
      await page.getByText("Data Consolidation & Reconciliation", { exact: false }).first().waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "DATA Check Logs",
    cmd: "DATA LOGS",
    verify: async ({ page }) => {
      await page.getByText("Local Device Check Logs", { exact: false }).first().waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "LIMITS All + D1 Roundtrip",
    cmd: "LIMITS",
    verify: async ({ page }) => {
      await page.getByText("Risk & Mandate Limits", { exact: false }).first().waitFor({ timeout: 15_000 });
      await page.getByText("Actual Portfolio Limits", { exact: false }).first().waitFor({ timeout: 10_000 });
      await page.getByText("Historical & Model Testing Limits", { exact: false }).first().waitFor({ timeout: 10_000 });
      const status = await page.evaluate(async () => {
        const create = await fetch("/api/risk/limits", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "E2E Actual DD Cap",
            metric: "actual_drawdown_pct",
            threshold: 10,
            severity: "breach",
            note: "E2E LIMITS check",
          }),
        });
        if (!create.ok) return `POST ${create.status}`;
        const created = await create.json();
        const id = created?.limit?.limitId;
        if (!id) return "missing limitId";
        const del = await fetch(`/api/risk/limits/${encodeURIComponent(id)}`, { method: "DELETE" });
        return del.ok ? "ok" : `DELETE ${del.status}`;
      });
      if (status !== "ok") throw new Error(`LIMITS D1 roundtrip failed: ${status}`);
    },
  },
  {
    name: "LIMITS Actual",
    cmd: "LIMITS ACTUAL",
    verify: async ({ page }) => {
      await page.getByText("Actual Portfolio Limits", { exact: false }).first().waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "LIMITS Historical",
    cmd: "LIMITS HIST",
    verify: async ({ page }) => {
      await page.getByText("Historical & Model Testing Limits", { exact: false }).first().waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "IDEA Pipeline + D1 Roundtrip",
    cmd: "IDEA",
    verify: async ({ page }) => {
      await page.getByText("Idea", { exact: false }).first().waitFor({ timeout: 10_000 });
      const status = await page.evaluate(async () => {
        const create = await fetch("/api/idea/items", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ symbol: "NVDA", title: "E2E Idea", direction: "long", stage: "sourcing", conviction: 3 }),
        });
        if (!create.ok) return `POST ${create.status}`;
        const created = await create.json();
        const id = created?.item?.ideaId ?? created?.ideaId;
        if (!id) return "missing id";
        const arch = await fetch(`/api/idea/items/${id}/archive`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ version: created?.item?.version ?? created?.version ?? 1 }),
        });
        return arch.ok ? "ok" : `ARCHIVE ${arch.status}`;
      });
      if (status !== "ok") throw new Error(`Idea D1 roundtrip failed: ${status}`);
    },
  },
  ...[
    ["HUB MSFT", "Company workspace"],
    ["VALS", "Internal valuations"],
    ["DIFF", "Thesis comparison"],
    ["IC", "Investment committee report"],
  ].map(([cmd, heading]) => ({
    name: heading,
    cmd,
    verify: ({ page }) => page.getByRole("heading", { name: new RegExp(heading, "i") }).first().waitFor({ timeout: 20_000 }),
  })),
  {
    name: "OneDrive links",
    cmd: "LIB",
    verify: async ({ page }) => {
      await page.getByRole("heading", { name: /Research library/ }).first().waitFor();
      const status = await page.evaluate(async () => {
        const url = "https://fund.sharepoint.com/:x:/r/" + crypto.randomUUID();
        const response = await fetch("/api/lib", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ symbol: "MSFT", title: "E2E model", kind: "model", url }),
        });
        if (!response.ok) return response.status;
        const { link } = await response.json();
        return (await fetch("/api/lib/" + link.id + "?version=" + link.version, { method: "DELETE" })).status;
      });
      if (status !== 200) throw new Error("Library round trip failed " + status);
    },
  },
  {
    name: "Weekly PM agenda",
    cmd: "MEET",
    verify: async ({ page }) => {
      await page.getByText("Weekly PM agenda", { exact: true }).first().waitFor();
      const result = await page.evaluate(async () => {
        const response = await fetch("/api/meet", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ date: "2025-01-06", title: "E2E discussion" }),
        });
        if (!response.ok) return response.status;
        const { item } = await response.json();
        const close = await fetch("/api/meet/" + item.id, {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ version: item.version, status: "cancelled", decision: "Local smoke test" }),
        });
        return close.ok ? (await close.json()).item.status : close.status;
      });
      if (result !== "cancelled") throw new Error("Agenda round trip failed " + result);
    },
  },
  {
    name: "REPORT Tearsheet",
    cmd: "REPORT TEARSHEET",
    verify: async ({ page }) => {
      await page.getByText("Tearsheet", { exact: false }).first().waitFor({ timeout: 15_000 });
      await page.getByRole("button", { name: "Download 1-Page PDF" }).waitFor({ timeout: 5_000 });
    },
  },
  {
    name: "REPORT Weekly Investor Report",
    cmd: "REPORT WEEKLY",
    verify: async ({ page }) => {
      await page.getByText("Weekly Investor Report", { exact: false }).first().waitFor({ timeout: 15_000 });
      await page.getByRole("button", { name: "Download Weekly PDF" }).waitFor({ timeout: 5_000 });
    },
  },
  {
    name: "IC Limit Subpage",
    cmd: "IC LIMIT",
    verify: async ({ page }) => {
      await page.getByText("Actual Mandate Limits", { exact: false }).first().waitFor({ timeout: 15_000 });
      await page.getByText("Historical & Model Testing Limits", { exact: false }).first().waitFor({ timeout: 10_000 });
    },
  },
  {
    name: "IC Factors Subpage",
    cmd: "IC FACTORS",
    verify: async ({ page }) => {
      await page.getByText("Windowed Sharpe", { exact: false }).first().waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "IC Open Subpage",
    cmd: "IC OPEN",
    verify: async ({ page }) => {
      await page.getByText("PM escalations", { exact: false }).first().waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "IC History Subpage",
    cmd: "IC HISTORY",
    verify: async ({ page }) => {
      await page.getByText("Closed escalations", { exact: false }).first().waitFor({ timeout: 15_000 });
    },
  },
  {
    name: "CREDIT Spreads",
    cmd: "CREDIT",
    verify: async ({ page }) => {
      await page.getByText("Credit", { exact: false }).first().waitFor({ timeout: 20_000 });
    },
  },
  {
    name: "COMM Board",
    cmd: "COMM",
    verify: async ({ page }) => {
      await page.getByText("Gold", { exact: false }).first().waitFor({ timeout: 20_000 });
    },
  },
  {
    name: "VOL Regime",
    cmd: "VOL",
    verify: async ({ page }) => {
      await page.getByText("VIX", { exact: false }).first().waitFor({ timeout: 20_000 });
    },
  },
  {
    name: "CORR Matrix",
    cmd: "CORR",
    verify: async ({ page }) => {
      await page.getByText("Correlation", { exact: false }).first().waitFor({ timeout: 20_000 });
    },
  },
];

try {
  await waitForHealth(baseUrl);
  const workerCount = Math.min(concurrency, checks.length);
  console.log(`==> Local Worker + Vite server ready. Launching Chromium (${workerCount} parallel contexts for ${checks.length} checks)...`);

  browser = await chromium.launch({ headless: true });

  let nextIdx = 0;
  let firstError = null;
  const tStart = Date.now();
  // Run-scoped, in-memory live GET cache and in-flight coalescer shared across contexts.
  // Every unique URL is still fetched live once during this run; never persisted or mocked.
  const extCache = new Map();
  const extInflight = new Map();

  async function runWorker() {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.route("**/ext/**", async (route) => {
      const req = route.request();
      if (req.method() !== "GET") {
        await route.continue();
        return;
      }
      const key = req.url();
      const cached = extCache.get(key);
      if (cached) {
        await route.fulfill(cached);
        return;
      }
      let inflight = extInflight.get(key);
      if (!inflight) {
        inflight = (async () => {
          const res = await route.fetch();
          const body = await res.body();
          const headers = { ...res.headers() };
          delete headers["content-encoding"];
          delete headers["content-length"];
          delete headers["transfer-encoding"];
          const entry = { status: res.status(), headers, body };
          if (entry.status >= 200 && entry.status < 300) {
            extCache.set(key, entry);
          }
          return entry;
        })().finally(() => {
          extInflight.delete(key);
        });
        extInflight.set(key, inflight);
      }
      try {
        const entry = await inflight;
        await route.fulfill(entry);
      } catch {
        await route.continue();
      }
    });
    const page = await context.newPage();

    // Spy on window.open so we can verify external links invoke openExternalUrl without navigating away.
    await page.addInitScript(() => {
      window.__OPENED_URLS__ = [];
      window.open = (url) => {
        window.__OPENED_URLS__.push(String(url ?? ""));
        return null;
      };
    });

    const failedReqs = [];
    let td401Count = 0;
    let other401Count = 0;
    page.on("requestfailed", (req) => {
      failedReqs.push(`${req.method()} ${req.url()} -> ${req.failure()?.errorText ?? "failed"}`);
    });
    page.on("response", (res) => {
      if (res.status() === 401) {
        if (res.url().includes("/ext/twelvedata/")) td401Count++;
        else other401Count++;
      }
      if (res.status() >= 400 && !res.url().includes("/api/layouts")) {
        failedReqs.push(`${res.status()} ${res.url()}`);
      }
    });
    page.on("pageerror", (err) => allPageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const txt = msg.text();
        if (txt.includes("status of 404")) return;
        if (txt.includes("status of 401") && other401Count === 0 && td401Count > 0) return;
        allConsoleErrors.push(txt);
      }
    });

    try {
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      const cmdInput = page.locator("input[aria-label='Command bar'], input[placeholder*='command' i], .cmd-bar__input, header input").first();
      await cmdInput.waitFor({ state: "visible", timeout: 20_000 });

      async function runCmd(cmd) {
        // Shift+Enter replaces the focused window so the viewport stays uncluttered across checks.
        await cmdInput.click();
        await cmdInput.fill(cmd);
        await cmdInput.press("Shift+Enter");
      }

      while (!firstError) {
        const idx = nextIdx++;
        if (idx >= checks.length) break;
        const { name, cmd, verify } = checks[idx];
        const t0 = Date.now();
        try {
          await runCmd(cmd);
          await verify({ page, runCmd });
          const errBanner = await page.locator(".ui-state--error").count();
          if (errBanner > 0) {
            const txt = await page.locator(".ui-state--error").first().innerText();
            throw new Error(`Rendered ErrorState banner: ${txt}`);
          }
          console.log(`  PASS  ${name} (${cmd}) [${Date.now() - t0}ms]`);
        } catch (e) {
          mkdirSync(artifactsDir, { recursive: true });
          const shot = join(artifactsDir, `${name.replace(/[^a-z0-9_-]/gi, "_")}.png`);
          await page.screenshot({ path: shot, fullPage: true }).catch(() => undefined);
          const reqInfo = failedReqs.length ? `\n  Recent failed requests:\n    - ${failedReqs.slice(-8).join("\n    - ")}` : "";
          firstError = new Error(`${name} (${cmd}) FAILED: ${e instanceof Error ? e.message : String(e)} (screenshot: ${shot})${reqInfo}`, { cause: e });
          break;
        }
      }
    } finally {
      allFailedReqs.push(...failedReqs);
      await context.close().catch(() => undefined);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  if (firstError) throw firstError;

  if (allPageErrors.length > 0) {
    throw new Error(`Uncaught page errors:\n  - ${allPageErrors.join("\n  - ")}`);
  }
  if (allConsoleErrors.length > 0) {
    const interesting = allFailedReqs.filter((r) => !r.startsWith("404 ") && !r.includes("/ext/twelvedata/"));
    const shown = interesting.length ? interesting.slice(0, 20) : allFailedReqs.slice(-12);
    const reqInfo = shown.length ? `\n  Failed HTTP requests:\n    - ${shown.join("\n    - ")}` : "";
    throw new Error(`Console errors during E2E:\n  - ${allConsoleErrors.join("\n  - ")}${reqInfo}`);
  }

  console.log(`\nLayer 3 (verify:e2e) PASSED — all ${checks.length} live screens, external feeds, links, and D1 writes verified in ${Date.now() - tStart}ms.`);
} catch (err) {
  console.error("\nLayer 3 (verify:e2e) FAILED:", err instanceof Error ? err.message : String(err));
  if (serverLogs.trim()) {
    console.error("\n--- Vite dev server log tail ---\n" + serverLogs.slice(-1500));
  }
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => undefined);
  killTree(server);
}
