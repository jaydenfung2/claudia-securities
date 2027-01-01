// Sets the app version everywhere it lives.
// Usage:
//   npm run app:version -- beta         (increment beta.N, or bump patch and start -beta.1)
//   npm run app:version -- beta:patch   (same as beta)
//   npm run app:version -- beta:minor   (stay in current minor/major beta, or bump minor to -beta.1)
//   npm run app:version -- beta:major   (stay in current major beta, or bump major to -beta.1)
//   npm run app:version -- stable       (drop -beta.N when promoting to main)
//   npm run app:version -- 4.4.0-beta.2 (explicit X.Y.Z or X.Y.Z-beta.N)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root, srcTauri } from "./_util.mjs";
import { compareVersions, nextAppVersion } from "./release-lib.mjs";

const spec = process.argv[2];
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

const confPath = join(srcTauri, "tauri.conf.json");
const current = JSON.parse(readFileSync(confPath, "utf8")).version;
let next;
try {
  next = nextAppVersion(current, spec);
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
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
console.log("\nOn experimental, commit, push, and run `npm run app:build:experimental -- --no-bundle`. When promoting to main (explicit prompt only), run `npm run app:version -- stable`, merge, push, and optionally `npm run app:tag -- --push`.");
