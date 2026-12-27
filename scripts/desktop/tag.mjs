// Creates (and optionally pushes) a vX.Y.Z release tag on main to trigger Desktop release CI.
// Usage:
//   npm run app:tag [-- --push] [-- --dry-run] [-- --help]
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { root, srcTauri } from "./_util.mjs";

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(`Usage: npm run app:tag [-- --push] [-- --dry-run] [-- --help]

Creates an annotated git tag vX.Y.Z matching desktop/src-tauri/tauri.conf.json
on the main branch. Pushing the tag triggers .github/workflows/desktop-release.yml.
Tags use vX.Y.Z (not desktop-vX.Y.Z) so they do not collide with draft GitHub Releases.

Options:
  --push        Push the new tag to origin after creating it
  --dry-run     Run checks and print git commands without creating or pushing a tag
  --help, -h    Show this help text`);
  process.exit(0);
}

const push = argv.includes("--push");
const dryRun = argv.includes("--dry-run");

const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

function git(args, { capture = true } = {}) {
  return spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
}

const confPath = join(srcTauri, "tauri.conf.json");
let version;
try {
  version = String(JSON.parse(readFileSync(confPath, "utf8")).version);
} catch (err) {
  fail(`Could not read version from desktop/src-tauri/tauri.conf.json: ${err instanceof Error ? err.message : String(err)}`);
}

if (!/^\d+\.\d+\.\d+$/.test(version)) {
  fail(`Version "${version}" in desktop/src-tauri/tauri.conf.json must be plain X.Y.Z for a release tag.`);
}

const branchRes = git(["rev-parse", "--abbrev-ref", "HEAD"]);
if (branchRes.status !== 0) fail("Could not determine the current git branch.");
const branch = branchRes.stdout.trim();
if (branch !== "main") {
  fail(`Release tags must be created from main (currently on "${branch}").`);
}

const statusRes = git(["status", "--porcelain"]);
if (statusRes.status !== 0) fail("Could not check git working tree status.");
if (statusRes.stdout.trim()) {
  if (dryRun) {
    console.warn("Warning: working tree has uncommitted changes (a real run will require a clean tree).");
  } else {
    fail("Working tree has uncommitted changes. Commit or stash them before creating a release tag.");
  }
}

const tag = `v${version}`;
const existsRes = git(["rev-parse", "--verify", `refs/tags/${tag}`]);
if (existsRes.status === 0) {
  fail(`Tag ${tag} already exists locally. Bump the version with npm run app:version -- <next> first.`);
}

if (dryRun) {
  console.log(`Dry run checks passed for release tag ${tag} on main.`);
  console.log(`  git tag -a ${tag} -m "Release ${tag}"`);
  if (push) console.log(`  git push origin ${tag}`);
  process.exit(0);
}

const tagRes = git(["tag", "-a", tag, "-m", `Release ${tag}`], { capture: false });
if (tagRes.status !== 0) fail(`Failed to create tag ${tag}.`);
console.log(`Created annotated tag ${tag}.`);

if (push) {
  const pushRes = git(["push", "origin", tag], { capture: false });
  if (pushRes.status !== 0) fail(`Failed to push tag ${tag} to origin.`);
  console.log(`Pushed ${tag} to origin. GitHub Actions will build and publish the desktop release.`);
} else {
  console.log(`Next: git push origin ${tag}`);
}
