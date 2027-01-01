// Builds the desktop app on this computer. Run with: npm run app:build
// If the update key is available (TAURI_SIGNING_PRIVATE_KEY, or ~/.claudia-securities/updater.key) and the public key
// file exists, this also makes signed update files. Otherwise it builds without them and no key is needed:
// the owner can sign later with npm run app:release.
// Mac builds universal (Apple Silicon and Intel) by default. Add --native to build for this Mac only (local testing).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopDir, keyFile, promptHidden, pubkeyFile, root, srcTauri, tauri } from "./_util.mjs";
import { installBinaryInPlace, updateExperimentalShortcuts } from "./experimental-shortcuts.mjs";

const native = process.argv.includes("--native");
const experimental = process.argv.includes("--experimental");
const noBundle = process.argv.includes("--no-bundle");
const bundles = { darwin: "app,dmg", win32: "nsis", linux: "deb" }[process.platform];
if (!bundles) {
  console.error(`Unsupported platform ${process.platform}.`);
  process.exit(1);
}

const args = noBundle ? ["build", "--no-bundle"] : ["build", "--bundles", bundles];
if (experimental) {
  args.push("--config", join(srcTauri, "tauri.experimental.conf.json"));
}
let targetDir = experimental ? "release-experimental" : "release";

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
  targetDir = join("universal-apple-darwin", experimental ? "release-experimental" : "release");
}

// The public key lets the built app check updates. It is not secret.
// With the private key available as well, the build also makes signed update files.
let signing = false;
const env = { ...process.env, CLAUDIA_BUILD_CHANNEL: experimental ? "experimental" : "stable" };
if (experimental) {
  console.log("Building experimental desktop app (separate ID, green EXP icon, updater disabled).");
} else if (existsSync(pubkeyFile)) {
  const pubkey = readFileSync(pubkeyFile, "utf8").trim();
  const config = { plugins: { updater: { pubkey } } };
  const haveKey = Boolean(env.TAURI_SIGNING_PRIVATE_KEY) || existsSync(keyFile);
  if (haveKey) {
    signing = true;
    config.bundle = { createUpdaterArtifacts: true };
    if (!env.TAURI_SIGNING_PRIVATE_KEY) env.TAURI_SIGNING_PRIVATE_KEY = keyFile;
    if (env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD === undefined) {
      env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = await promptHidden("Update key password: ");
    }
  }
  const configPath = join(mkdtempSync(join(tmpdir(), "claudia-tauri-")), "updater.json");
  writeFileSync(configPath, JSON.stringify(config));
  args.push("--config", configPath);
} else {
  console.log(
    "Note: desktop/updater-pubkey.txt not found. This build will not be able to update itself.\n" +
      "Run npm run app:keys once (owner only) to set that up.",
  );
}
if (!experimental) {
  console.log(signing ? "Signing update files with the update key." : "Building without update files (no update key found).");
} else {
  args.push("--", "--profile", "release-experimental");
}

const result = tauri(args, { cwd: desktopDir, env });
if (result.status !== 0) process.exit(result.status ?? 1);

if (experimental && process.platform === "win32" && process.env.LOCALAPPDATA) {
  const installDir = join(process.env.LOCALAPPDATA, "Claudia Securities Experimental");
  const builtDir = join(srcTauri, "target", targetDir);
  const builtExe = join(builtDir, "claudia-securities.exe");
  if (existsSync(builtExe)) {
    const rev = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
    const commit = rev.status === 0 ? rev.stdout.trim() : "unknown";
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const stampJson = JSON.stringify(
      { commit, version: String(pkg.version ?? "0.0.0"), builtAt: new Date().toISOString() },
      null,
      2,
    );
    // Always stamp the repo build output so the launcher can fast-install it without rebuilding.
    writeFileSync(join(builtDir, ".experimental-build-stamp.json"), stampJson);

    mkdirSync(installDir, { recursive: true });
    const installedExe = join(installDir, "claudia-securities.exe");
    const pendingExe = join(installDir, "claudia-securities.pending.exe");
    const pendingStamp = join(installDir, ".pending-stamp.json");
    const stampPath = join(installDir, ".build-stamp.json");
    const versionStr = String(pkg.version ?? "0.0.0");
    try {
      const outcome = installBinaryInPlace({
        srcExe: builtExe,
        destExe: installedExe,
        stampPath,
        stampJson,
        pendingExe,
        pendingStamp,
      });
      if (outcome.mode === "copied") {
        console.log(`Updated installed binary at ${installedExe}`);
      } else if (outcome.mode === "swapped-live") {
        console.log(`Updated claudia-securities.exe in place while Experimental is open; close and relaunch to run v${versionStr}.`);
      } else if (outcome.mode === "staged") {
        console.warn("Claudia Securities Experimental is currently open. Staged update at claudia-securities.pending.exe; close and relaunch to swap automatically.");
      } else {
        const msg = outcome.error instanceof Error ? outcome.error.message : String(outcome.error ?? "unknown error");
        console.warn(`Could not update installed experimental binary: ${msg}`);
      }
    } catch (err) {
      console.warn(`Could not update installed experimental binary: ${err instanceof Error ? err.message : String(err)}`);
    }

    const pinnedExe = join(installDir, "Claudia-Securities-Experimental.exe");
    const iconPath = join(srcTauri, "icons-experimental", "icon.ico");
    if (existsSync(pinnedExe)) {
      updateExperimentalShortcuts({ installDir, pinnedExe, iconPath });
    }
  }
}

if (noBundle) {
  console.log(`\nDone. Standalone binary is under ${join(srcTauri, "target", targetDir)}`);
} else {
  console.log(`\nDone. Outputs are under ${join(srcTauri, "target", targetDir, "bundle")}`);
  console.log("  mac: macos/ (the .app) and dmg/   windows: nsis/   linux: deb/");
}
if (process.platform === "linux") console.log("Linux builds are for local testing only.");
else if (experimental) {
  console.log("This experimental build installs side-by-side as 'Claudia Securities Experimental' without overwriting main.");
} else {
  if (native) console.log("This build is for this Mac's chip only. Use it for testing, or upload it as a single-chip build.");
  console.log("Next: npm run app:upload");
}
