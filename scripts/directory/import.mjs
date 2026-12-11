#!/usr/bin/env node
// Loads the Nasdaq Trader symbol files into security_directory (local D1 by default).
// Usage: npm run directory:import -- [--remote] [--env <name>] [--full] [--dry-run] [--allow-mass-delist]
//          [--nasdaq-file <path> --other-file <path>] [--sec-email <addr> | --sec-file <path>]
// By default only rows that differ from the database are written (D1 bills rows written, FTS index rows
// included). --full upserts every row (use for an empty database). --dry-run prints counts and the first
// 20 SQL lines and writes nothing. --env is passed to every wrangler call (e.g. --remote --env preview).
// The import fails if it would deactivate more than 10% of active rows unless --allow-mass-delist is given.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NASDAQ_URL, OTHER_URL, SEC_TICKERS_URL, MIN_ROWS, buildDiffSql, buildSql, countByExchange, mergeParsed, parseSecTickers, parseSymbolFile, secKey } from "./lib.mjs";

const fail = (/** @type {string} */ msg) => {
  console.error(`directory:import: ${msg}`);
  process.exit(1);
};

const args = process.argv.slice(2);
let remote = false;
let envName = null;
let full = false;
let dryRun = false;
let allowMassDelist = false;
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
  else if (a === "--env") envName = args[++i] ?? fail("--env needs a name");
  else if (a === "--full") full = true;
  else if (a === "--dry-run") dryRun = true;
  else if (a === "--allow-mass-delist") allowMassDelist = true;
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

const npx = process.platform === "win32" ? "npx.cmd" : "npx";
const wranglerBase = ["wrangler", "d1", "execute", "DB", remote ? "--remote" : "--local", ...(envName ? ["--env", envName] : [])];

/** Current nasdaqtrader rows. wrangler --json prints an array of {results: [...], success, meta}. */
function readExisting() {
  const query = "SELECT directory_id, name, asset_class, active, cik FROM security_directory WHERE source = 'nasdaqtrader'";
  const res = spawnSync(npx, [...wranglerBase, "--json", "--command", query], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (res.status !== 0) fail(`reading current rows failed (wrangler exited with ${res.status ?? res.signal}): ${res.stderr ?? ""}`);
  const out = res.stdout ?? "";
  let json;
  try {
    // Skip any banner text before the JSON array.
    json = JSON.parse(out.slice(out.indexOf("[")));
  } catch {
    return fail(`could not parse wrangler --json output: ${out.slice(0, 200)}`);
  }
  const results = Array.isArray(json) ? json[0]?.results : undefined;
  if (!Array.isArray(results)) return fail(`unexpected wrangler --json output shape: ${out.slice(0, 200)}`);
  return results;
}

/** @type {string} */
let sql;
const runTs = new Date().toISOString();
if (full) {
  sql = buildSql(parsed.rows, runTs, ciks ?? undefined);
  console.log("Full import: every row is upserted.");
} else {
  const existing = readExisting();
  const diff = buildDiffSql(parsed.rows, existing, runTs, ciks ?? undefined);
  const c = diff.counts;
  console.log(`Diff: ${c.inserted} inserted, ${c.updated} updated, ${c.deactivated} deactivated, ${c.unchanged} unchanged`);
  const active = existing.filter((e) => e.active).length;
  if (!allowMassDelist && c.deactivated > active * 0.1) {
    fail(`would deactivate ${c.deactivated} of ${active} active rows (more than 10%); pass --allow-mass-delist if that is right.`);
  }
  sql = diff.sql;
  if (sql === "") {
    console.log("Nothing changed.");
    process.exit(0);
  }
}

if (dryRun) {
  console.log("Dry run, nothing written. First SQL lines:");
  console.log(sql.split("\n").slice(0, 20).join("\n"));
  process.exit(0);
}

const dir = mkdtempSync(join(tmpdir(), "directory-import-"));
const file = join(dir, "directory-import.sql");
try {
  writeFileSync(file, sql);
  const res = spawnSync(npx, [...wranglerBase, "--file", file], { stdio: "inherit" });
  if (res.status !== 0) fail(`wrangler exited with ${res.status ?? res.signal}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("Done.");
