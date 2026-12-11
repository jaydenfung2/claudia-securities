// Uploads a folder of already signed files to R2 and records them in the release databases.
// Usage: node scripts/desktop/publish.mjs --channel beta|stable --version V --dir <dir> [--notes "..."] [--dry-run]
// Most people want npm run app:release instead, which downloads and signs first.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { publishCore } from "./publish-core.mjs";
import { findArtifacts } from "./release-lib.mjs";

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

const channel = opt("channel");
const version = opt("version");
const dir = opt("dir");
if (!["beta", "stable"].includes(channel)) fail("--channel must be beta or stable.");
if (!version) fail("--version is required.");
if (!dir) fail("--dir is required.");

function walk(d, out = []) {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

try {
  const artifacts = findArtifacts(walk(dir));
  publishCore({ channel, version, artifacts, notes: opt("notes", ""), dryRun: argv.includes("--dry-run") });
} catch (e) {
  fail(e.message);
}
