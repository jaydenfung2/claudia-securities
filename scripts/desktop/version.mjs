// Sets the app version everywhere it lives.
// Usage: npm run app:version -- 0.2.1   (or a beta such as 0.2.1-beta.1)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root, srcTauri } from "./_util.mjs";
import { compareVersions, isAllowedAppVersion } from "./release-lib.mjs";

const next = process.argv[2];
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};
if (!isAllowedAppVersion(next)) fail("Give a version like 0.2.1 or 0.2.1-beta.1.");

const confPath = join(srcTauri, "tauri.conf.json");
const current = JSON.parse(readFileSync(confPath, "utf8")).version;
if (compareVersions(next, current) <= 0) fail(`New version ${next} must be higher than the current version ${current}.`);

/** Replaces the first match of re in a file. Fails loudly if it is not found. */
function edit(file, re, replacement) {
  const text = readFileSync(file, "utf8");
  if (!re.test(text)) fail(`Could not find the version in ${file}.`);
  re.lastIndex = 0;
  writeFileSync(file, text.replace(re, replacement));
  console.log(`  updated ${file.slice(root.length + 1)}`);
}

console.log(`Version ${current} -> ${next}`);
edit(confPath, /("version"\s*:\s*")[^"]+(")/, `$1${next}$2`);
edit(join(srcTauri, "Cargo.toml"), /(\[package\][^[]*?\r?\nversion\s*=\s*")[^"]+(")/, `$1${next}$2`);
edit(join(srcTauri, "Cargo.lock"), /(\[\[package\]\]\r?\nname = "claudia-securities"\r?\nversion = ")[^"]+(")/, `$1${next}$2`);
edit(join(root, "package.json"), /("version"\s*:\s*")[^"]+(")/, `$1${next}$2`);
// package-lock.json: the root "version" and packages[""].version (the first two "version" keys).
let count = 0;
edit(join(root, "package-lock.json"), /("version"\s*:\s*")[^"]+(")/g, (m, p1, p2) => (count++ < 2 ? `${p1}${next}${p2}` : m));
console.log("\nCommit these changes, merge to main, then run `npm run app:tag -- --push` (or build locally with `npm run app:build`).");
