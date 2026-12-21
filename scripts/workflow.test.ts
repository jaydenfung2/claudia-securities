// @vitest-environment node
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { createApp } from "../worker/index";
import { createFakeD1, createKeys, makeEnv } from "../worker/testing";

it.runIf(process.env.WORKFLOW_BROWSER === "1")("connects OneDrive, company research and committee discussions", async () => {
  const { build } = await import("vite");
  await build({
    mode: "development",
    define: { "import.meta.env.DEV": "true" },
    build: { outDir: "../.e2e-artifacts/client", emptyOutDir: true },
    logLevel: "error",
  });
  const { raw, d1 } = createFakeD1();
  raw.exec(readFileSync("core/seed/local-seed.sql", "utf8"));
  raw.exec("INSERT INTO securities (security_id, symbol, exchange, name, asset_class, currency) VALUES ('s1','NVDA','XNAS','Nvidia','equity','USD')");
  const { jwks, sign } = await createKeys();
  const app = createApp({ jwks });
  const env = makeEnv(d1);
  const email = raw.prepare("SELECT email FROM users WHERE role='admin'").get()!.email as string;
  const token = await sign({ email });
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== "http://localhost") return route.abort();
    if (url.pathname.startsWith("/api/")) {
      const res = await app.request(url.href, {
        method: req.method(), headers: { ...req.headers(), "Cf-Access-Jwt-Assertion": token },
        body: req.postData() ?? undefined,
      }, env);
      return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
    }
    if (url.pathname === "/") return route.fulfill({ path: ".e2e-artifacts/client/index.html" });
    if (/^\/assets\/[a-zA-Z0-9._-]+$/.test(url.pathname)) return route.fulfill({ path: ".e2e-artifacts/client" + url.pathname });
    return route.fulfill({ status: 404 });
  });
  const cmd = async (text: string) => {
    const input = page.locator("input[aria-label='Command bar'], input[placeholder*='command' i], .cmd-bar__input, header input").first();
    await input.click();
    await input.fill(text);
    await input.press("Shift+Enter");
  };
  const click = (name: string) => page.getByRole("button", { name, exact: true }).first().click();
  try {
    await page.goto("http://localhost/");
    await cmd("LIB");
    await click("Add link");
    await page.getByLabel("Ticker", { exact: true }).first().fill("NVDA");
    await page.getByLabel("Title", { exact: true }).fill("Analyst case");
    await page.getByPlaceholder("Paste a OneDrive or SharePoint link").fill("https://fund.sharepoint.com/:x:/r/test");
    await click("Save link");
    await page.getByText("Analyst case").first().waitFor();
    await cmd("MEET");
    await click("Suggest item");
    await page.getByLabel("Ticker", { exact: true }).first().fill("NVDA");
    await page.getByLabel("Discussion topic").fill("Concentration exception");
    await click("Add to agenda");
    await click("Record outcome");
    await page.getByLabel("Outcome", { exact: true }).selectOption("escalated");
    await page.getByLabel("Rationale").fill("Review the cap");
    await click("Save outcome");
    await click("Open IC");
    await page.locator(".ic-report").getByText("Review the cap", { exact: false }).waitFor();
    await page.getByText("Investment committee report", { exact: true }).first().waitFor();
    expect(raw.prepare("SELECT count(*) AS n FROM trades").get()?.n).toBe(0);
    await cmd("VALS");
    await page.getByText("Internal valuations").first().waitFor();
    await cmd("DIFF");
    await page.getByText("Thesis comparison").first().waitFor();
    await cmd("HUB NVDA");
    await page.locator(".company-hub").getByText("Analyst case").waitFor();
    await page.locator(".company-hub").getByText("Concentration exception", { exact: false }).waitFor();
    await cmd("LIB NVDA");
    await click("Archive");
    await click("Archive for everyone");
    await page.getByText("No links shared", { exact: false }).waitFor();
    expect(raw.prepare("SELECT count(*) AS n FROM lib_links WHERE archived_at IS NULL").get()?.n).toBe(0);
    expect(errors).toEqual([]);
  } catch (e) {
    console.log(errors, (await page.locator("body").innerText()).slice(-900));
    throw e;
  } finally {
    await browser.close();
    raw.close();
  }
}, 35000);
