// Releases an uploaded build to the beta or stable channel. Run by the owner, on the owner's Mac.
// Usage: npm run app:release -- --version 0.2.1 --channel beta|stable [--notes "..."] [--dry-run]
// It downloads the draft release from GitHub, signs the update files with your local key,
// uploads them to Cloudflare R2 and records them in the release database.
import { existsSync, mkdtempSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keyFile, promptHidden, root, tauri } from "./_util.mjs";
import { downloadAssets, getRelease, repoSlug, setReleaseBody } from "./gh.mjs";
import { publishCore } from "./publish-core.mjs";
import { assertChannelAllowed, findArtifacts, nameHasVersion, parseVersion, releaseTag } from "./release-lib.mjs";

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
const dryRun = argv.includes("--dry-run");
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

try {
  await main();
} catch (e) {
  fail(e.message);
}

async function main() {
  const version = opt("version");
  const channel = opt("channel");
  if (!version || !parseVersion(version)) fail("--version is required, for example --version 0.2.1.");
  if (!["beta", "stable"].includes(channel ?? "")) fail("--channel must be beta or stable.");
  assertChannelAllowed(version, channel);

  const env = { ...process.env };
  if (!dryRun && !env.TAURI_SIGNING_PRIVATE_KEY) {
    env.TAURI_SIGNING_PRIVATE_KEY_PATH ||= keyFile;
    if (!existsSync(env.TAURI_SIGNING_PRIVATE_KEY_PATH)) {
      fail(`Signing key not found at ${env.TAURI_SIGNING_PRIVATE_KEY_PATH}. This command is for the owner, on the owner's Mac. Create a key with npm run app:keys.`);
    }
  }

  const slug = repoSlug();
  const tag = releaseTag(version);
  const release = getRelease(slug, tag);
  if (!release) fail(`No release ${tag} found in ${slug}. Someone needs to run npm run app:upload first.`);

  const dir = mkdtempSync(join(tmpdir(), "claudia-release-"));
  console.log(`Downloading ${tag} from ${slug}`);
  downloadAssets(slug, tag, dir);

  // Never trust signatures that came with the download. We make our own.
  for (const n of readdirSync(dir)) if (n.endsWith(".sig")) unlinkSync(join(dir, n));
  const names = readdirSync(dir);
  const updaters = names.filter((n) => /\.app\.tar\.gz$|-setup\.exe$/.test(n));
  if (!updaters.length) fail(`${tag} has no .app.tar.gz or -setup.exe files to release.`);
  for (const n of names) {
    if (/\.(dmg|app\.tar\.gz|exe)$/.test(n) && !nameHasVersion(n, version)) fail(`${n} does not match version ${version}.`);
  }

  if (dryRun) {
    console.log("Dry run: not signing. Using placeholder signatures.");
    for (const n of updaters) writeFileSync(join(dir, `${n}.sig`), "<signature>");
  } else {
    if (!env.TAURI_SIGNING_PRIVATE_KEY && env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD === undefined) {
      env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = await promptHidden("Update key password (typing is hidden): ");
    }
    for (const n of updaters) {
      console.log(`Signing ${n}`);
      // The password travels in the environment variable, not on the command line.
      const r = tauri(["signer", "sign", "--app-version", version, join(dir, n)], { cwd: root, env });
      if (r.status !== 0) fail(`Signing ${n} failed. Check the key password.`);
      if (!existsSync(join(dir, `${n}.sig`))) fail(`Signing ${n} did not produce a .sig file.`);
    }
  }

  const files = readdirSync(dir).map((n) => join(dir, n));
  const artifacts = findArtifacts(files);
  publishCore({ channel, version, artifacts, notes: opt("notes", ""), dryRun });

  const stamp = `Released to ${channel} on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`;
  if (dryRun) {
    console.log(`Dry run: would add "${stamp}" to the ${tag} release notes.`);
  } else {
    const fresh = getRelease(slug, tag) ?? release;
    setReleaseBody(slug, tag, `${fresh.body.trimEnd()}\n\n${stamp}`, fresh.id);
    console.log(`Added "${stamp}" to the ${tag} release notes. The GitHub release stays a draft.`);
  }
  console.log(`Downloaded files: ${dir}`);
}
