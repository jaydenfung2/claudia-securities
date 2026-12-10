#!/usr/bin/env node
// Loads the Nasdaq Trader symbol files into security_directory (local D1 by default).
// Usage: npm run directory:import -- [--remote] [--nasdaq-file <path> --other-file <path>]
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NASDAQ_URL, OTHER_URL, MIN_ROWS, buildSql, countByExchange, mergeParsed, parseSymbolFile } from "./lib.mjs";

const fail = (/** @type {string} */ msg) => {
  console.error(`directory:import: ${msg}`);
  process.exit(1);
};

const args = process.argv.slice(2);
let remote = false;
let nasdaqFile = null;
let otherFile = null;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--remote") remote = true;
  else if (a === "--nasdaq-file") nasdaqFile = args[++i] ?? fail("--nasdaq-file needs a path");
  else if (a === "--other-file") otherFile = args[++i] ?? fail("--other-file needs a path");
  else fail(`unknown argument ${a}`);
}
if ((nasdaqFile === null) !== (otherFile === null)) fail("give both --nasdaq-file and --other-file, or neither");

async function load(/** @type {string | null} */ file, /** @type {string} */ url) {
  if (file !== null) return readFileSync(file, "utf8");
  const res = await fetch(url);
  if (!res.ok) fail(`download of ${url} failed: HTTP ${res.status}`);
  return res.text();
}

const [nasdaqText, otherText] = await Promise.all([load(nasdaqFile, NASDAQ_URL), load(otherFile, OTHER_URL)]);
const parsed = mergeParsed([parseSymbolFile(nasdaqText, { kind: "nasdaq" }), parseSymbolFile(otherText, { kind: "other" })]);

console.log(`Rows parsed: ${parsed.rows.length}`);
for (const [mic, n] of Object.entries(countByExchange(parsed.rows)).sort()) console.log(`  ${mic}: ${n}`);
console.log(`Skipped test issues: ${parsed.skippedTest}`);
console.log(`Skipped bad symbols: ${parsed.skippedBadSymbol}`);
console.log(`Skipped unknown exchange: ${parsed.skippedUnknownExchange}`);
console.log(`Skipped duplicates: ${parsed.skippedDuplicate}`);

if (parsed.rows.length < MIN_ROWS) fail(`only ${parsed.rows.length} valid rows (need at least ${MIN_ROWS}); refusing to import a suspect download.`);

const dir = mkdtempSync(join(tmpdir(), "directory-import-"));
const file = join(dir, "directory-import.sql");
try {
  writeFileSync(file, buildSql(parsed.rows, new Date().toISOString()));
  const cmd = process.platform === "win32" ? "npx.cmd" : "npx";
  const res = spawnSync(cmd, ["wrangler", "d1", "execute", "DB", remote ? "--remote" : "--local", "--file", file], { stdio: "inherit" });
  if (res.status !== 0) fail(`wrangler exited with ${res.status ?? res.signal}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("Done.");
