// Verifies baked build metadata inside a built client bundle before publishing or deploying.
// Usage: node scripts/verify-release-metadata.mjs --channel <stable|beta|experimental> [--dir dist/client]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};

const channel = String(opt("channel", "")).trim().toLowerCase();
const dirArg = String(opt("dir", "dist/client"));
const bundleDir = resolve(root, dirArg);

const fail = (msg) => {
  console.error(`verify-release-metadata FAILED: ${msg}`);
  process.exit(1);
};

if (!["stable", "beta", "experimental"].includes(channel)) {
  fail(`--channel must be stable, beta, or experimental (got "${channel || "(empty)"}").`);
}

const assetsDir = join(bundleDir, "assets");
if (!existsSync(assetsDir)) {
  fail(`Assets directory not found at ${assetsDir}.`);
}

const gitInfoRe =
  /(?:"branch"|branch)\s*:\s*["'`]([^"'`]+)["'`]\s*,\s*(?:"commit"|commit)\s*:\s*["'`]([^"'`]+)["'`]\s*,\s*(?:"mainCommit"|mainCommit)\s*:\s*(?:null|["'`][^"'`]*["'`])\s*,\s*(?:"aheadOfMain"|aheadOfMain)\s*:\s*(\[[^\]]*\])/;

let match = null;
let matchedFile = "";
for (const file of readdirSync(assetsDir).filter((f) => f.endsWith(".js")).sort()) {
  const content = readFileSync(join(assetsDir, file), "utf8");
  const m = gitInfoRe.exec(content);
  if (m) {
    match = m;
    matchedFile = file;
    break;
  }
}

if (!match) {
  fail(`Could not find baked GIT_INFO object in ${assetsDir}/*.js.`);
}

const branch = match[1];
const commit = match[2];
const aheadOfMain = match[3].replace(/\s+/g, "");

if (branch === "HEAD") {
  fail(`Baked GIT_INFO.branch is "HEAD" in ${matchedFile}. Detached HEAD must never ship in any channel.`);
}

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const pkgVersion = String(pkg.version ?? "");

if (channel === "stable") {
  if (branch !== "main") {
    fail(`Stable build in ${matchedFile} has GIT_INFO.branch="${branch}" (expected "main").`);
  }
  if (aheadOfMain !== "[]") {
    fail(`Stable build in ${matchedFile} has non-empty GIT_INFO.aheadOfMain=${aheadOfMain} (expected []).`);
  }

  const tauriConf = JSON.parse(readFileSync(join(root, "desktop", "src-tauri", "tauri.conf.json"), "utf8"));
  const tauriVersion = String(tauriConf.version ?? "");
  const identifier = String(tauriConf.identifier ?? "");
  const cargoToml = readFileSync(join(root, "desktop", "src-tauri", "Cargo.toml"), "utf8");
  const cargoMatch = /\[package\][^[]*?\r?\nversion\s*=\s*"([^"]+)"/.exec(cargoToml);
  const cargoVersion = cargoMatch?.[1] ?? "";

  if (!/^\d+\.\d+\.\d+$/.test(pkgVersion)) {
    fail(`Stable build requires plain X.Y.Z version in package.json (got "${pkgVersion}").`);
  }
  if (tauriVersion !== pkgVersion) {
    fail(`Version mismatch: package.json=${pkgVersion}, desktop/src-tauri/tauri.conf.json=${tauriVersion}.`);
  }
  if (cargoVersion !== pkgVersion) {
    fail(`Version mismatch: package.json=${pkgVersion}, desktop/src-tauri/Cargo.toml=${cargoVersion}.`);
  }
  if (identifier.endsWith(".experimental")) {
    fail(`Stable build cannot use experimental bundle identifier "${identifier}".`);
  }
}

console.log(
  `verify-release-metadata PASSED (channel=${channel}, version=${pkgVersion}, branch=${branch}, commit=${commit}, aheadOfMain=${aheadOfMain}, file=${matchedFile}).`,
);
