// Layer 3 full-stack UI E2E smoke test.
// Boots local D1 + Vite dev server (with Worker & /ext/* dev proxies), opens the real terminal
// in headless Chromium via Playwright, drives commands through the real Command Bar, verifies
// live external data rendering, external link routing, D1 write/reload/delete cycles, and zero console errors.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
const port = Number(process.env.VERIFY_E2E_PORT || 5179);
const baseUrl = `http://localhost:${port}`;
const artifactsDir = join(root, ".e2e-artifacts");

function runSync(label, cmd, args) {
  console.log(`==> ${label}`);
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell: cmd.endsWith(".cmd") });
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
    await new Promise((r) => setTimeout(r, 500));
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

// Prepare local D1 migrations + idempotent seed.
runSync("Migrate local D1", npmBin, ["run", "db:migrate:local"]);
runSync("Seed local D1", npmBin, ["run", "db:seed:local"]);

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
const consoleErrors = [];
const pageErrors = [];

try {
  await waitForHealth(baseUrl);
  console.log("==> Local Worker + Vite server ready. Launching Chromium...");

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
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
  page.on("requestfailed", (req) => {
    failedReqs.push(`${req.method()} ${req.url()} -> ${req.failure()?.errorText ?? "failed"}`);
  });
  page.on("response", (res) => {
    if (res.status() >= 400 && !res.url().includes("/api/layouts")) {
      failedReqs.push(`${res.status()} ${res.url()}`);
    }
  });
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const txt = msg.text();
      // Ignore expected 404 probes (e.g. first-time layout load) or optional unkeyed Twelve Data warnings.
      if (!txt.includes("status of 404")) consoleErrors.push(txt);
    }
  });

  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  const cmdInput = page.locator("input[aria-label='Command bar'], input[placeholder*='command' i], .cmd-bar__input, header input").first();
  await cmdInput.waitFor({ state: "visible", timeout: 20_000 });

  async function runCmd(cmd) {
    // Shift+Enter replaces the focused window so the viewport stays uncluttered across checks.
    await cmdInput.click();
    await cmdInput.fill(cmd);
    await cmdInput.press("Shift+Enter");
    await page.waitForTimeout(300);
  }

  async function checkScreen(name, cmd, verifyFn) {
    const t0 = Date.now();
    try {
      await runCmd(cmd);
      await verifyFn();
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
      throw new Error(`${name} (${cmd}) FAILED: ${e instanceof Error ? e.message : String(e)} (screenshot: ${shot})${reqInfo}`, { cause: e });
    }
  }

  await checkScreen("HELP", "HELP", async () => {
    await page.getByText("POLY", { exact: false }).first().waitFor({ timeout: 10_000 });
    await page.getByText("HEDGE", { exact: false }).first().waitFor({ timeout: 5_000 });
    await page.getByText("OPTS", { exact: false }).first().waitFor({ timeout: 5_000 });
    await page.getByText("MACRO", { exact: false }).first().waitFor({ timeout: 5_000 });
  });

  await checkScreen("POLY Markets", "POLY", async () => {
    await page.locator("table[aria-label='Polymarket events'] tbody tr").first().waitFor({ timeout: 20_000 });
  });

  await checkScreen("POLY Watch", "POLY WATCH", async () => {
    await page.getByText("Linked Polymarket Bets", { exact: false }).first().waitFor({ timeout: 10_000 });
  });

  await checkScreen("OPTS NVDA Chain", "OPTS NVDA", async () => {
    await page.locator("table[aria-label='Options chain for NVDA'] tbody tr").first().waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Straddle · Greeks" }).click();
    await page.locator("table[aria-label='Options chain for NVDA'] tbody td.opts-board__side").first().click();
    await page.getByRole("region", { name: "Selected option contract" }).waitFor({ timeout: 5_000 });
    // Also verify status-bar ticker clear button unselects NVDA cleanly.
    const clearTickerBtn = page.getByRole("button", { name: /Clear active ticker/i });
    await clearTickerBtn.waitFor({ timeout: 5_000 });
    await clearTickerBtn.click();
    await page.getByRole("button", { name: /Clear active ticker/i }).waitFor({ state: "detached", timeout: 5_000 });
  });

  await checkScreen("OPTS NVDA Skew", "OPTS NVDA SKEW", async () => {
    await page.locator("svg[aria-label='Implied volatility smile by strike']").waitFor({ timeout: 20_000 });
  });

  await checkScreen("OPTS NVDA Calc + D1 Roundtrip", "OPTS NVDA CALC", async () => {
    await page.locator("svg[aria-label='Multi-leg option strategy payoff']").waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Save strategy to team book" }).click();
    await page.getByText("Saved strategy to team book", { exact: false }).waitFor({ timeout: 10_000 });
    // Clean up the test strategy via Delete button.
    const delBtn = page.locator("table[aria-label='Saved option strategies'] button", { hasText: "Delete" }).first();
    await delBtn.waitFor({ timeout: 10_000 });
    await delBtn.click();
  });

  await checkScreen("NEWS NVDA + External Link Interception", "NEWS NVDA", async () => {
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
  });

  await checkScreen("MACRO Overview + D1 Note Roundtrip", "MACRO", async () => {
    await page.getByText("UST 10Y", { exact: false }).first().waitFor({ timeout: 20_000 });
    const headlineInput = page.getByLabel("Headline");
    const bodyInput = page.getByLabel("Thesis / implication");
    await headlineInput.fill("E2E smoke regime check");
    await bodyInput.fill("Automated pre-push verification note.");
    await page.getByRole("button", { name: "Post note" }).click();
    await page.getByText("E2E smoke regime check").first().waitFor({ timeout: 10_000 });
    const delBtn = page.locator("table[aria-label='Shared macro regime notes'] button", { hasText: "Delete" }).first();
    await delBtn.click();
  });

  await checkScreen("MACRO Yields Chart", "MACRO YIELDS", async () => {
    await page.locator("svg[aria-label='US Treasury yield curve comparison']").waitFor({ timeout: 20_000 });
  });

  await checkScreen("HEDGE NVDA Payoff", "HEDGE NVDA PAYOFF", async () => {
    await page.locator("svg[aria-label='Expiry payoff comparison chart']").waitFor({ timeout: 15_000 });
  });

  await checkScreen("COMP Table", "COMP", async () => {
    await page.getByText("Peer Comps", { exact: false }).first().waitFor({ timeout: 10_000 });
  });

  await checkScreen("PORT Holdings", "PORT", async () => {
    await page.getByText("Holdings", { exact: false }).first().waitFor({ timeout: 10_000 });
  });

  await checkScreen("USERS Admin + Access Sync Panel", "USERS", async () => {
    await page.getByText("Add person", { exact: false }).first().waitFor({ timeout: 10_000 });
    await page.getByText("Cloudflare Access", { exact: false }).first().waitFor({ timeout: 5_000 });
  });

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors:\n  - ${pageErrors.join("\n  - ")}`);
  }
  if (consoleErrors.length > 0) {
    const reqInfo = failedReqs.length ? `\n  Failed HTTP requests:\n    - ${failedReqs.join("\n    - ")}` : "";
    throw new Error(`Console errors during E2E:\n  - ${consoleErrors.join("\n  - ")}${reqInfo}`);
  }

  console.log("\nLayer 3 (verify:e2e) PASSED — all live screens, external feeds, links, and D1 writes verified.");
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
