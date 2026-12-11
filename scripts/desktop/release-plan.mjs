// Decides whether a push should build and release the desktop app. Used by the Desktop release workflow.
// Usage: node scripts/desktop/release-plan.mjs --channel beta|stable --run-number N
// Prints release=true|false, version=... and reason=..., and writes them to $GITHUB_OUTPUT when set.
// Exits 0 whether or not there is a release (skipping is not a failure). Exits 1 only on real errors.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { srcTauri, wrangler } from "./_util.mjs";
import { planRelease } from "./release-lib.mjs";

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

const channel = opt("channel");
const runNumber = opt("run-number");
if (!["beta", "stable"].includes(channel)) fail("--channel must be beta or stable.");
if (channel === "beta" && !/^\d+$/.test(runNumber ?? "")) fail("--run-number must be a whole number.");

let base;
try {
  base = JSON.parse(readFileSync(join(srcTauri, "tauri.conf.json"), "utf8")).version;
} catch (e) {
  fail(`Could not read the app version from tauri.conf.json: ${e.message}`);
}
if (!/^\d+\.\d+\.\d+$/.test(String(base))) {
  fail(`The app version in tauri.conf.json is "${base}". Automatic releases need a plain X.Y.Z version. Run npm run app:version -- X.Y.Z.`);
}

// Is this exact version already a stable release? Ask production.
const sql = `SELECT COUNT(*) AS n FROM desktop_releases WHERE version = '${base}' AND channel = 'stable'`;
const r = wrangler(["d1", "execute", "DB", "--remote", "--json", "--command", sql], { capture: true });
if (r.error || r.status !== 0) fail("Could not ask the production database whether this version is already released.");

let n;
try {
  const parsed = JSON.parse(r.stdout);
  n = Number((Array.isArray(parsed) ? parsed[0] : parsed)?.results?.[0]?.n);
} catch {
  fail(`Could not read the database answer: ${String(r.stdout).slice(0, 300)}`);
}
if (!Number.isFinite(n)) fail(`The database answer had no count: ${String(r.stdout).slice(0, 300)}`);

let plan;
try {
  plan = planRelease({ channel, base, alreadyStable: n > 0, runNumber });
} catch (e) {
  fail(e.message);
}

const lines = [`release=${plan.release}`, `version=${plan.version}`, `reason=${plan.reason}`];
console.log(lines.join("\n"));
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
