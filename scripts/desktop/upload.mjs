// Uploads the build you just made to a draft GitHub release. Run with: npm run app:upload
// Anyone can do this (no signing key). The owner later runs npm run app:release.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { root, srcTauri } from "./_util.mjs";
import { ghOrThrow, getRelease, repoSlug, setReleaseBody } from "./gh.mjs";
import { isPrerelease, macArchFromPath, nameHasVersion, releaseTag, releaseTitle, uploadNames } from "./release-lib.mjs";

const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};
const git = (...a) => spawnSync("git", a, { cwd: root, encoding: "utf8" }).stdout.trim();

/** Every release/bundle folder under target, newest layout first. */
function bundleDirs() {
  const target = join(srcTauri, "target");
  const out = [];
  if (!existsSync(target)) return out;
  const direct = join(target, "release", "bundle");
  if (existsSync(direct)) out.push(direct);
  for (const e of readdirSync(target, { withFileTypes: true })) {
    const b = join(target, e.name, "release", "bundle");
    if (e.isDirectory() && existsSync(b)) out.push(b);
  }
  return out;
}

const mtime = (p) => statSync(p).mtimeMs;
const list = (dir, test) => (existsSync(dir) ? readdirSync(dir).filter(test).map((n) => join(dir, n)) : []);
const newest = (paths) => paths.sort((a, b) => mtime(b) - mtime(a))[0];

async function main() {
  if (spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).stdout.trim()) {
    throw new Error("You have uncommitted changes. Commit them (and rebuild) first, so the build matches a commit.");
  }
  const version = JSON.parse(readFileSync(join(srcTauri, "tauri.conf.json"), "utf8")).version;
  const sha = git("rev-parse", "HEAD");
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  const who = git("config", "user.name") || "someone";
  const tag = releaseTag(version);

  const platform = { darwin: "mac", win32: "windows" }[process.platform];
  if (!platform) throw new Error("Upload is for Mac and Windows builds. Linux builds are for local testing only.");

  const dirs = bundleDirs();
  const tmp = mkdtempSync(join(tmpdir(), "claudia-upload-"));
  const files = [];
  let label;

  if (platform === "mac") {
    const dmgs = dirs.flatMap((d) => list(join(d, "dmg"), (n) => n.endsWith(".dmg")));
    const dmg = newest(dmgs);
    if (!dmg) throw new Error("No .dmg found. Run npm run app:build first.");
    if (!nameHasVersion(dmg, version)) {
      throw new Error(`${basename(dmg)} does not match version ${version}. It is a stale build. Run npm run app:build again.`);
    }
    const bundle = dirname(dirname(dmg));
    const app = newest(list(join(bundle, "macos"), (n) => n.endsWith(".app")));
    if (!app) throw new Error(`No .app found next to the dmg in ${bundle}. Run npm run app:build again.`);
    const arch = macArchFromPath(dmg, process.arch);
    const names = uploadNames(version, { macArch: arch });
    const archive = join(tmp, names.macUpdater);
    // Archive root is <App>.app. COPYFILE_DISABLE stops macOS adding ._ files.
    const t = spawnSync("tar", ["-czf", archive, "-C", dirname(app), basename(app)], { env: { ...process.env, COPYFILE_DISABLE: "1" }, stdio: "inherit" });
    if (t.status !== 0) throw new Error("tar failed while making the update archive.");
    const dmgOut = join(tmp, names.dmg);
    copyFileSync(dmg, dmgOut);
    files.push(archive, dmgOut);
    label = `Mac (${arch})`;
  } else {
    const exes = dirs.flatMap((d) => list(join(d, "nsis"), (n) => n.endsWith("-setup.exe")));
    const exe = newest(exes);
    if (!exe) throw new Error("No -setup.exe found. Run npm run app:build first.");
    if (!nameHasVersion(exe, version)) {
      throw new Error(`${basename(exe)} does not match version ${version}. It is a stale build. Run npm run app:build again.`);
    }
    const out = join(tmp, uploadNames(version, { windows: true }).windows);
    copyFileSync(exe, out);
    files.push(out);
    label = "Windows";
  }

  const slug = repoSlug();
  const line = `- ${label} built by ${who} from commit ${sha} on branch ${branch} (${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC)`;
  const existing = getRelease(slug, tag);
  if (!existing) {
    const args = ["release", "create", tag, "--repo", slug, "--draft", "--title", releaseTitle(version), "--notes", `Unreleased builds. Run npm run app:release to publish.\n\n${line}`];
    if (isPrerelease(version)) args.push("--prerelease");
    console.log(`Creating draft release ${tag}`);
    ghOrThrow(args);
  }
  console.log(`Uploading ${files.map((f) => basename(f)).join(", ")}`);
  ghOrThrow(["release", "upload", tag, "--repo", slug, ...files, "--clobber"]);
  if (existing && !existing.body.includes(line)) {
    setReleaseBody(slug, tag, `${existing.body.trimEnd()}\n${line}`, existing.id);
  }
  console.log(`\nUploaded ${label} build ${version} to the draft release ${tag} in ${slug}.`);
  console.log("The owner can now run: npm run app:release -- --version " + version + " --channel beta");
}

try {
  await main();
} catch (e) {
  fail(e.message);
}
