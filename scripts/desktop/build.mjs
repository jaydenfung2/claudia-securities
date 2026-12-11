// Builds the desktop app on this computer. Run with: npm run app:build
// No signing key is needed. The owner signs update files later, in npm run app:release.
// Mac builds universal (Apple Silicon and Intel) by default. Add --native to build for this Mac only (local testing).
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopDir, pubkeyFile, srcTauri, tauri } from "./_util.mjs";

const native = process.argv.includes("--native");
const bundles = { darwin: "app,dmg", win32: "nsis", linux: "deb" }[process.platform];
if (!bundles) {
  console.error(`Unsupported platform ${process.platform}.`);
  process.exit(1);
}

const args = ["build", "--bundles", bundles];
let targetDir = "release";

if (process.platform === "darwin" && !native) {
  const need = ["aarch64-apple-darwin", "x86_64-apple-darwin"];
  const r = spawnSync("rustup", ["target", "list", "--installed"], { encoding: "utf8" });
  if (r.error || r.status !== 0) {
    console.error("Could not run rustup. Install Rust from https://rustup.rs, then try again.");
    process.exit(1);
  }
  const have = r.stdout.split(/\s+/);
  const missing = need.filter((t) => !have.includes(t));
  if (missing.length) {
    console.error(`A universal Mac build needs both Mac Rust targets. Run this, then build again:\n  rustup target add ${missing.join(" ")}`);
    process.exit(1);
  }
  args.push("--target", "universal-apple-darwin");
  targetDir = join("universal-apple-darwin", "release");
}

// The public key lets the built app check updates. It is not secret. Update files are NOT created here.
if (existsSync(pubkeyFile)) {
  const pubkey = readFileSync(pubkeyFile, "utf8").trim();
  const config = { plugins: { updater: { pubkey } } };
  const configPath = join(mkdtempSync(join(tmpdir(), "claudia-tauri-")), "updater.json");
  writeFileSync(configPath, JSON.stringify(config));
  args.push("--config", configPath);
} else {
  console.log(
    "Note: desktop/updater-pubkey.txt not found. This build will not be able to update itself.\n" +
      "Run npm run app:keys once (owner only) to set that up.",
  );
}

const result = tauri(args, { cwd: desktopDir });
if (result.status !== 0) process.exit(result.status ?? 1);

console.log(`\nDone. Outputs are under ${join(srcTauri, "target", targetDir, "bundle")}`);
console.log("  mac: macos/ (the .app) and dmg/   windows: nsis/   linux: deb/");
if (process.platform === "linux") console.log("Linux builds are for local testing only.");
else {
  if (native) console.log("This build is for this Mac's chip only. Use it for testing, or upload it as a single-chip build.");
  console.log("Next: npm run app:upload");
}
