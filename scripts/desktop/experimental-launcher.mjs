// Auto-updating launcher for the pinned Claudia Securities Experimental executable.
// Usage:
//   node scripts/desktop/experimental-launcher.mjs [--gui] [--apply-update] [--build-only]
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupOldExperimentalBinaries, installBinaryInPlace } from "./experimental-shortcuts.mjs";

const thisFile = fileURLToPath(import.meta.url);
const defaultRepoDir = resolve(dirname(thisFile), "..", "..");

const args = new Set(process.argv.slice(2));
const guiMode = args.has("--gui");
const applyUpdate = args.has("--apply-update");
const buildOnly = args.has("--build-only");

const installDir =
  process.platform === "win32" && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, "Claudia Securities Experimental")
    : join(homedir(), ".claudia-securities", "experimental");
const appExeName = process.platform === "win32" ? "claudia-securities.exe" : "claudia-securities";
const pendingExeName = process.platform === "win32" ? "claudia-securities.pending.exe" : "claudia-securities.pending";
const appExe = join(installDir, appExeName);
const pendingExe = join(installDir, pendingExeName);
const stampPath = join(installDir, ".build-stamp.json");
const pendingStampPath = join(installDir, ".pending-stamp.json");
const configPath = join(installDir, "launcher-config.json");

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function runGit(repoDir, gitArgs, timeout = 15_000) {
  return spawnSync("git", gitArgs, {
    cwd: repoDir,
    encoding: "utf8",
    timeout,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

function launchDetached(exePath) {
  const child = spawn(exePath, [], {
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  child.unref();
}

function stampMatches(stamp, head, pkgVersion) {
  if (!stamp || typeof stamp !== "object") return false;
  if (head !== "unknown" && stamp.commit !== head) return false;
  if (stamp.version !== pkgVersion) return false;
  return true;
}

function makeStampJson(commit, version) {
  return JSON.stringify({ commit, version, builtAt: new Date().toISOString() }, null, 2);
}

function writeStamp(file, commit, version) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, makeStampJson(commit, version));
}

function checkForUpdate(repoDir) {
  const stamp = readJson(stampPath);
  const exeExists = existsSync(appExe);

  // Best-effort fetch; offline or unreachable remotes never block launch.
  runGit(repoDir, ["fetch", "origin", "experimental"], 8000);

  const branchRes = runGit(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const headRes = runGit(repoDir, ["rev-parse", "HEAD"]);
  const statusRes = runGit(repoDir, ["status", "--porcelain"]);
  const branch = branchRes.status === 0 ? branchRes.stdout.trim() : "unknown";
  const head = headRes.status === 0 ? headRes.stdout.trim() : "unknown";
  const dirty = statusRes.status === 0 ? statusRes.stdout.trim().length > 0 : true;

  let pkgVersion = "0.0.0";
  const pkg = readJson(join(repoDir, "package.json"));
  if (pkg && typeof pkg.version === "string") pkgVersion = pkg.version;

  let remoteAhead = false;
  if (branch === "experimental" && !dirty) {
    const revList = runGit(repoDir, ["rev-list", "--count", "HEAD..origin/experimental"]);
    if (revList.status === 0 && Number(revList.stdout.trim()) > 0) {
      remoteAhead = true;
    }
  }

  let reason = "";
  if (!exeExists) reason = "Experimental binary is not installed yet";
  else if (remoteAhead) reason = "New commits found on origin/experimental";
  else if (head !== "unknown" && stamp?.commit !== head) reason = "Local checkout commit differs from installed build";
  else if (stamp?.version !== pkgVersion) reason = `Version changed (${stamp?.version ?? "none"} -> ${pkgVersion})`;

  return {
    needsUpdate: reason !== "",
    reason,
    exeExists,
    branch,
    head,
    dirty,
    pkgVersion,
    remoteAhead,
  };
}

function resolveRepoBuiltDir(repoDir) {
  const fastDir = join(repoDir, "desktop", "src-tauri", "target", "release-experimental");
  if (existsSync(join(fastDir, appExeName))) return fastDir;
  return join(repoDir, "desktop", "src-tauri", "target", "release");
}

/**
 * Installs a matching pre-built or staged experimental binary immediately without running
 * a full Cargo rebuild. Returns true if the update was installed cleanly.
 */
function tryFastInstall(repoDir, status) {
  if (status.remoteAhead) return false;
  const repoBuiltDir = resolveRepoBuiltDir(repoDir);
  const repoBuiltExe = join(repoBuiltDir, appExeName);
  const repoBuiltStampPath = join(repoBuiltDir, ".experimental-build-stamp.json");

  const candidates = [
    { exe: pendingExe, stamp: readJson(pendingStampPath), label: "staged update" },
    { exe: repoBuiltExe, stamp: readJson(repoBuiltStampPath), label: "pre-built repo binary" },
  ];

  for (const cand of candidates) {
    if (!existsSync(cand.exe)) continue;
    if (!stampMatches(cand.stamp, status.head, status.pkgVersion)) continue;
    try {
      const outcome = installBinaryInPlace({
        srcExe: cand.exe,
        destExe: appExe,
        stampPath,
        stampJson: makeStampJson(cand.stamp.commit, cand.stamp.version),
        pendingExe,
        pendingStamp: pendingStampPath,
      });
      if (outcome.mode === "copied" || outcome.mode === "swapped-live") {
        console.log(`Applied ${cand.label}: v${cand.stamp.version} (${String(cand.stamp.commit).slice(0, 7)})`);
        return true;
      }
      console.warn(`Could not swap ${cand.label} because Claudia Securities Experimental is still running.`);
      return false;
    } catch (err) {
      console.warn(`Could not apply ${cand.label}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }
  return false;
}

function performUpdate(repoDir, status) {
  console.log("Checking for Experimental updates...");
  if (status.reason) console.log(`Update needed: ${status.reason}`);

  if (status.branch === "experimental" && !status.dirty && status.remoteAhead) {
    console.log("Fast-forwarding experimental from origin/experimental...");
    const mergeRes = spawnSync("git", ["merge", "--ff-only", "origin/experimental"], {
      cwd: repoDir,
      stdio: "inherit",
    });
    if (mergeRes.status !== 0) {
      console.warn("Could not fast-forward from origin/experimental. Continuing with the local checkout.");
    }
  }

  console.log("Building Claudia Securities Experimental binary...");
  const buildScript = join(repoDir, "scripts", "desktop", "build.mjs");
  const buildRes = spawnSync(process.execPath, [buildScript, "--experimental", "--no-bundle"], {
    cwd: repoDir,
    stdio: "inherit",
  });
  if (buildRes.status !== 0) {
    return false;
  }

  mkdirSync(installDir, { recursive: true });
  const repoBuiltDir = resolveRepoBuiltDir(repoDir);
  const builtExe = join(repoBuiltDir, appExeName);
  const repoBuiltStampPath = join(repoBuiltDir, ".experimental-build-stamp.json");
  if (!existsSync(builtExe)) {
    console.error(`Expected built executable not found at ${builtExe}`);
    return false;
  }

  const headAfter = runGit(repoDir, ["rev-parse", "HEAD"]);
  const commit = headAfter.status === 0 ? headAfter.stdout.trim() : status.head;
  const pkgAfter = readJson(join(repoDir, "package.json"));
  const version = pkgAfter && typeof pkgAfter.version === "string" ? pkgAfter.version : status.pkgVersion;
  const stampJson = makeStampJson(commit, version);
  writeStamp(repoBuiltStampPath, commit, version);

  try {
    const outcome = installBinaryInPlace({
      srcExe: builtExe,
      destExe: appExe,
      stampPath,
      stampJson,
      pendingExe,
      pendingStamp: pendingStampPath,
    });
    if (outcome.mode === "copied" || outcome.mode === "swapped-live") {
      console.log(`Installed Claudia Securities Experimental v${version} (${commit.slice(0, 7)})`);
      return true;
    }
    if (outcome.mode === "staged") {
      console.warn("Claudia Securities Experimental is open. Staged update for instant install on next launch.");
      return false;
    }
    console.warn("Could not overwrite the installed binary because Claudia Securities Experimental is open. Close it and relaunch to update.");
    return false;
  } catch (err) {
    console.error(`Could not install updated binary: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

cleanupOldExperimentalBinaries(installDir);

const config = readJson(configPath);
const repoDir = config && typeof config.repoDir === "string" && existsSync(config.repoDir) ? config.repoDir : defaultRepoDir;

if (buildOnly) {
  const status = checkForUpdate(repoDir);
  const ok = performUpdate(repoDir, { ...status, needsUpdate: true, reason: status.reason || "Initial pin build" });
  if (!ok) process.exit(1);
  process.exit(0);
}

const status = checkForUpdate(repoDir);

if (!applyUpdate && !status.needsUpdate && status.exeExists) {
  launchDetached(appExe);
  process.exit(0);
}

if (!applyUpdate && tryFastInstall(repoDir, status)) {
  launchDetached(appExe);
  process.exit(0);
}

if (!applyUpdate && guiMode && process.platform === "win32") {
  const psEscape = (s) => s.replace(/'/g, "''");
  const psCmd = `Start-Process -FilePath '${psEscape(process.execPath)}' -ArgumentList @('${psEscape(thisFile)}','--apply-update') -WorkingDirectory '${psEscape(repoDir)}'`;
  const updater = spawn("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", psCmd], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  updater.unref();
  process.exit(0);
}

const updated = performUpdate(repoDir, status);
if (!updated) {
  if (existsSync(appExe)) {
    console.warn("Launching the existing installed Experimental version instead.");
  } else {
    console.error("No installed Experimental binary is available to launch.");
    process.exit(1);
  }
}

launchDetached(appExe);
process.exit(0);
