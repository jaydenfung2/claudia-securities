#!/usr/bin/env node
// Loads the Nasdaq Trader symbol files into security_directory (local D1 by default).
// Usage: npm run directory:import -- [--remote] [--nasdaq-file <path> --other-file <path>] [--sec-email <addr> | --sec-file <path>]
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NASDAQ_URL, OTHER_URL, SEC_TICKERS_URL, MIN_ROWS, buildSql, countByExchange, mergeParsed, parseSecTickers, parseSymbolFile, secKey } from "./lib.mjs";

const fail = (/** @type {string} */ msg) => {
  console.error(`directory:import: ${msg}`);
  process.exit(1);
};

const args = process.argv.slice(2);
let remote = false;
let nasdaqFile = null;
let otherFile = null;
let secFile = null;
// The SEC asks for a contact email. Default to the local dev user's email in .dev.vars.
function devEmail() {
  try {
    const m = /^DEV_USER_EMAIL\s*=\s*"?([^"\s]+)"?/m.exec(readFileSync(".dev.vars", "utf8"));
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}
let secEmail = process.env["SEC_CONTACT_EMAIL"]?.trim() || devEmail();
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--remote") remote = true;
  else if (a === "--nasdaq-file") nasdaqFile = args[++i] ?? fail("--nasdaq-file needs a path");
  else if (a === "--other-file") otherFile = args[++i] ?? fail("--other-file needs a path");
  else if (a === "--sec-file") secFile = args[++i] ?? fail("--sec-file needs a path");
  else if (a === "--sec-email") secEmail = args[++i] ?? fail("--sec-email needs an address");
  else fail(`unknown argument ${a}`);
}
if ((nasdaqFile === null) !== (otherFile === null)) fail("give both --nasdaq-file and --other-file, or neither");

async function load(/** @type {string | null} */ file, /** @type {string} */ url) {
  if (file !== null) return readFileSync(file, "utf8");
  const res = await fetch(url);
  if (!res.ok) fail(`download of ${url} failed: HTTP ${res.status}`);
  return res.text();
}

/** SEC ticker -> CIK map, or null (with a warning) when unavailable. Never fails the import. */
async function loadCiks() {
  try {
    if (secFile !== null) return parseSecTickers(JSON.parse(readFileSync(secFile, "utf8")));
    if (!secEmail) {
      console.warn("Warning: no SEC_CONTACT_EMAIL, --sec-email or DEV_USER_EMAIL in .dev.vars; importing without CIKs.");
      return null;
    }
    const res = await fetch(SEC_TICKERS_URL, {
      headers: { "User-Agent": `Claudia Securities directory import ${secEmail}`, Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseSecTickers(await res.json());
  } catch (e) {
    console.warn(`Warning: SEC ticker list unavailable (${e instanceof Error ? e.message : "error"}); importing without CIKs.`);
    return null;
  }
}

const [nasdaqText, otherText] = await Promise.all([load(nasdaqFile, NASDAQ_URL), load(otherFile, OTHER_URL)]);
const ciks = await loadCiks();
const parsed = mergeParsed([parseSymbolFile(nasdaqText, { kind: "nasdaq" }), parseSymbolFile(otherText, { kind: "other" })]);

console.log(`Rows parsed: ${parsed.rows.length}`);
for (const [mic, n] of Object.entries(countByExchange(parsed.rows)).sort()) console.log(`  ${mic}: ${n}`);
console.log(`Skipped test issues: ${parsed.skippedTest}`);
console.log(`Skipped bad symbols: ${parsed.skippedBadSymbol}`);
console.log(`Skipped unknown exchange: ${parsed.skippedUnknownExchange}`);
console.log(`Skipped duplicates: ${parsed.skippedDuplicate}`);
if (ciks) console.log(`SEC CIKs: ${ciks.size} tickers listed, ${parsed.rows.filter((r) => ciks.has(secKey(r.symbol))).length} directory rows matched`);

if (parsed.rows.length < MIN_ROWS) fail(`only ${parsed.rows.length} valid rows (need at least ${MIN_ROWS}); refusing to import a suspect download.`);

const dir = mkdtempSync(join(tmpdir(), "directory-import-"));
const file = join(dir, "directory-import.sql");
try {
  writeFileSync(file, buildSql(parsed.rows, new Date().toISOString(), ciks ?? undefined));
  const cmd = process.platform === "win32" ? "npx.cmd" : "npx";
  const res = spawnSync(cmd, ["wrangler", "d1", "execute", "DB", remote ? "--remote" : "--local", "--file", file], { stdio: "inherit" });
  if (res.status !== 0) fail(`wrangler exited with ${res.status ?? res.signal}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("Done.");
