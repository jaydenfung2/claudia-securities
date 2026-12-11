// GitHub CLI helpers for the desktop upload and release scripts.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { root } from "./_util.mjs";
import { parseRepoSlug } from "./release-lib.mjs";

/** Finds the GitHub CLI: PATH, then ~/.local/gh/bin/gh, then the GH_BIN environment variable. */
export function ghBin() {
  const onPath = spawnSync("gh", ["--version"], { encoding: "utf8" });
  if (!onPath.error && onPath.status === 0) return "gh";
  for (const candidate of [join(homedir(), ".local", "gh", "bin", "gh"), process.env.GH_BIN]) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error(
    "The GitHub CLI (gh) was not found. Install it from https://cli.github.com, run gh auth login, and try again.\n" +
      "If it is installed somewhere unusual, set GH_BIN to its full path.",
  );
}

let bin;
/** Runs gh. Returns { status, stdout }. stderr goes to the console unless quiet. */
export function gh(args, { quiet = false } = {}) {
  bin ??= ghBin();
  const r = spawnSync(bin, args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["inherit", "pipe", quiet ? "pipe" : "inherit"] });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

export function ghOrThrow(args) {
  const r = gh(args);
  if (r.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed.`);
  return r.stdout;
}

/** "owner/repo" of the origin remote. */
export function repoSlug() {
  const r = spawnSync("git", ["remote", "get-url", "origin"], { cwd: root, encoding: "utf8" });
  const slug = r.status === 0 ? parseRepoSlug(r.stdout) : null;
  if (!slug) throw new Error("Could not read the owner and repo from git remote origin.");
  return slug;
}

/** The release with this tag, drafts included, or null. Returns { id, body, draft, assets: [{ id, name }] }. */
export function getRelease(slug, tag) {
  const view = gh(["release", "view", tag, "--repo", slug, "--json", "body,isDraft,assets"], { quiet: true });
  if (view.status === 0) {
    const j = JSON.parse(view.stdout);
    return { body: j.body ?? "", draft: j.isDraft, assets: (j.assets ?? []).map((a) => ({ id: a.apiUrl?.split("/").pop(), name: a.name })) };
  }
  // Some gh versions cannot find a draft by tag, so look in the full list.
  const list = gh(["api", `repos/${slug}/releases`, "--paginate", "--jq", ".[] | @json"], { quiet: true });
  if (list.status !== 0) {
    if (/gh auth login|not logged in|authentication/i.test(view.stderr + list.stderr)) {
      throw new Error("The GitHub CLI is not signed in. Run gh auth login.");
    }
    if (/release not found/i.test(view.stderr)) return null;
    throw new Error(`Could not look up the release.\n${view.stderr}${list.stderr}`);
  }
  for (const line of list.stdout.split("\n").filter(Boolean)) {
    const j = JSON.parse(line);
    if (j.tag_name === tag) {
      return { id: j.id, body: j.body ?? "", draft: j.draft, assets: j.assets.map((a) => ({ id: a.id, name: a.name })) };
    }
  }
  return null;
}

/** Replaces the release notes. Tries gh release edit, then the API (for drafts). */
export function setReleaseBody(slug, tag, body, releaseId) {
  const r = gh(["release", "edit", tag, "--repo", slug, "--notes", body], { quiet: true });
  if (r.status === 0) return;
  const id = releaseId ?? getRelease(slug, tag)?.id;
  const api = gh(["api", "--method", "PATCH", `repos/${slug}/releases/${id}`, "-f", `body=${body}`], { quiet: true });
  if (api.status !== 0) throw new Error(`Could not update the release notes.\n${r.stderr}${api.stderr}`);
}

/** Downloads every asset of a release into dir. Falls back to the API when gh release download cannot see a draft. */
export function downloadAssets(slug, tag, dir) {
  const r = gh(["release", "download", tag, "--repo", slug, "-D", dir, "--clobber"], { quiet: true });
  if (r.status === 0) return;
  const rel = getRelease(slug, tag);
  if (!rel) throw new Error(`No release ${tag} found in ${slug}.`);
  if (!rel.assets.length) throw new Error(`Release ${tag} has no files.`);
  bin ??= ghBin();
  for (const a of rel.assets) {
    const fd = openSync(join(dir, a.name), "w");
    try {
      const d = spawnSync(bin, ["api", "-H", "Accept: application/octet-stream", `repos/${slug}/releases/assets/${a.id}`], { stdio: ["inherit", fd, "inherit"] });
      if (d.status !== 0) throw new Error(`Could not download ${a.name}.`);
    } finally {
      closeSync(fd);
    }
  }
}
