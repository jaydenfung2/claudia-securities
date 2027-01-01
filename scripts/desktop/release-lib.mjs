// Pure helpers for the desktop release scripts. No file or network access here, so they are easy to test.

export const PROD_URL = "https://pm-terminal.claudiasecurities.workers.dev";
export const PREVIEW_URL = "https://pm-terminal-preview.claudiasecurities.workers.dev";

const fileName = (p) => p.split(/[\\/]/).pop();
export const safeName = (p) => fileName(p).replace(/[^A-Za-z0-9._-]+/g, "_");

export const MAC_ARCHES = ["universal", "aarch64", "x86_64"];

// ---- Versions ----

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** Parses 1.2.3 or 1.2.3-beta.4. Returns null if it is not a version. */
export function parseVersion(v) {
  const m = typeof v === "string" ? VERSION_RE.exec(v) : null;
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] };
}

/** App versions we allow: X.Y.Z or X.Y.Z-beta.N. */
export const isAllowedAppVersion = (v) => typeof v === "string" && /^\d+\.\d+\.\d+(-beta\.\d+)?$/.test(v);

/**
 * Computes the next allowed app version from `current` and either an explicit version
 * (`X.Y.Z` / `X.Y.Z-beta.N`) or a semantic keyword:
 *   - `beta` / `beta:patch`: if in beta, increment N; else bump PATCH and start `-beta.1`.
 *   - `beta:minor`: if in a minor/major beta (PATCH = 0), increment N; else bump MINOR, reset PATCH, start `-beta.1`.
 *   - `beta:major`: if in a major beta (MINOR = 0, PATCH = 0), increment N; else bump MAJOR, reset MINOR/PATCH, start `-beta.1`.
 *   - `stable`: drop `-beta.N` when promoting a beta to `main`.
 *   - `patch` / `minor` / `major`: direct stable bumps.
 */
export function nextAppVersion(current, spec) {
  const raw = typeof spec === "string" ? spec.trim() : "";
  if (isAllowedAppVersion(raw)) return raw;

  const parsed = parseVersion(current);
  if (!parsed) throw new Error(`Current version "${current}" is not valid.`);
  const [major, minor, patch] = parsed.nums;
  const isBeta = parsed.pre.length === 2 && parsed.pre[0] === "beta" && /^\d+$/.test(parsed.pre[1]);
  const betaN = isBeta ? Number(parsed.pre[1]) : 0;

  switch (raw.toLowerCase()) {
    case "beta":
    case "beta:patch":
      return isBeta ? `${major}.${minor}.${patch}-beta.${betaN + 1}` : `${major}.${minor}.${patch + 1}-beta.1`;
    case "beta:minor":
      return isBeta && patch === 0
        ? `${major}.${minor}.0-beta.${betaN + 1}`
        : `${major}.${minor + 1}.0-beta.1`;
    case "beta:major":
      return isBeta && minor === 0 && patch === 0
        ? `${major}.0.0-beta.${betaN + 1}`
        : `${major + 1}.0.0-beta.1`;
    case "stable":
      if (!isBeta) throw new Error(`Current version ${current} is already stable.`);
      return `${major}.${minor}.${patch}`;
    case "patch":
      return `${major}.${minor}.${patch + 1}`;
    case "minor":
      return `${major}.${minor + 1}.0`;
    case "major":
      return `${major + 1}.0.0`;
    default:
      throw new Error(
        `Give a version like 4.4.0 or 4.4.0-beta.2, or a keyword: beta, beta:patch, beta:minor, beta:major, stable, patch, minor, major.`,
      );
  }
}

export const isPrerelease = (v) => String(v).includes("-");

/** Semver precedence: negative if a < b, 0 if equal, positive if a > b. A release beats its own prereleases. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`Cannot compare "${a}" and "${b}".`);
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] < y.nums[i] ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const r = y.pre[i];
    if (p === undefined) return -1;
    if (r === undefined) return 1;
    if (p === r) continue;
    const pn = /^\d+$/.test(p);
    const rn = /^\d+$/.test(r);
    if (pn && rn) return Number(p) < Number(r) ? -1 : 1;
    if (pn !== rn) return pn ? -1 : 1;
    return p < r ? -1 : 1;
  }
  return 0;
}

/** Prerelease versions may only go to beta. */
export function assertChannelAllowed(version, channel) {
  if (!["beta", "stable"].includes(channel)) throw new Error(`Channel must be beta or stable, got "${channel}".`);
  if (isPrerelease(version) && channel !== "beta") {
    throw new Error(`${version} is a prerelease, so it can only go to the beta channel.`);
  }
}

/** "owner/repo" from a git remote URL (https or ssh). Returns null if it cannot be read. */
export function parseRepoSlug(url) {
  const m = /[:/]([^/:]+)\/([^/:]+?)(?:\.git)?\/?$/.exec(String(url).trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

export const releaseTag = (version) => `desktop-v${version}`;
export const releaseTitle = (version) => `Claudia Securities ${version}`;

// ---- Build outputs and upload names ----

/** Mac arch of a build: universal, aarch64 or x86_64. Taken from the target folder in the path, else the host. */
export function macArchFromPath(p, hostArch) {
  const s = p.replace(/\\/g, "/");
  if (s.includes("universal-apple-darwin")) return "universal";
  if (s.includes("aarch64-apple-darwin")) return "aarch64";
  if (s.includes("x86_64-apple-darwin")) return "x86_64";
  const host = { arm64: "aarch64", aarch64: "aarch64", x64: "x86_64", x86_64: "x86_64" }[hostArch];
  if (!host) throw new Error(`Cannot tell the Mac architecture (host ${hostArch}).`);
  return host;
}

/** The name must contain the app version, otherwise the build is stale. */
export const nameHasVersion = (name, version) => fileName(name).includes(`_${version}_`);

/** Names of the files uploaded to GitHub. The arch is part of the Mac names. */
export function uploadNames(version, { macArch, windows } = {}) {
  const out = {};
  if (macArch) {
    if (!MAC_ARCHES.includes(macArch)) throw new Error(`Unknown Mac architecture "${macArch}".`);
    out.dmg = `Claudia-Securities_${version}_${macArch}.dmg`;
    out.macUpdater = `Claudia-Securities_${version}_${macArch}.app.tar.gz`;
  }
  if (windows) out.windows = `Claudia-Securities_${version}_x64-setup.exe`;
  return out;
}

/** Arch from an uploaded Mac file name, or null if the name has none. */
export function macArchFromName(name) {
  const m = /_(universal|aarch64|x86_64)\.(?:dmg|app\.tar\.gz)$/.exec(fileName(name));
  return m ? m[1] : null;
}

function withSig(paths, file) {
  const sig = paths.find((p) => p === `${file}.sig`);
  if (!sig) throw new Error(`Missing signature file for ${fileName(file)}. Expected ${fileName(file)}.sig next to it.`);
  return sig;
}

/**
 * Picks the Mac and Windows files out of a list of paths. Either platform may be null, but not both.
 * A Mac build without an arch in its file name is treated as universal.
 */
export function findArtifacts(paths) {
  const macUpdater = paths.find((p) => /\.app\.tar\.gz$/.test(p));
  const dmg = paths.find((p) => /\.dmg$/.test(p));
  const winUpdater = paths.find((p) => /-setup\.exe$/.test(p));
  if (macUpdater && !dmg) throw new Error("Found a Mac updater file but no .dmg installer.");
  const mac = macUpdater
    ? {
        updater: macUpdater,
        sig: withSig(paths, macUpdater),
        dmg,
        arch: macArchFromName(macUpdater) ?? macArchFromName(dmg) ?? "universal",
      }
    : null;
  const windows = winUpdater ? { updater: winUpdater, sig: withSig(paths, winUpdater) } : null;
  if (!mac && !windows) throw new Error("No Mac (.app.tar.gz, .dmg) or Windows (-setup.exe) files found.");
  return { mac, windows };
}

/** Warnings for platforms that are not in this release. */
export function missingPlatformWarnings(artifacts) {
  const out = [];
  if (!artifacts.mac) out.push("WARNING: no Mac build in this release. Mac users will not get this version.");
  if (!artifacts.windows) out.push("WARNING: no Windows build in this release. Windows users will not get this version.");
  return out;
}

// ---- R2 keys and database rows ----

const macKey = (version, arch, p) => `${version}/darwin-${arch}/${safeName(p)}`;
const winKey = (version, p) => `${version}/windows-x86_64/${safeName(p)}`;

/** Files to upload to R2, as { file, key }. */
export function plannedUploads(version, artifacts) {
  const out = [];
  if (artifacts.mac) {
    const arch = artifacts.mac.arch ?? "universal";
    out.push({ file: artifacts.mac.updater, key: macKey(version, arch, artifacts.mac.updater) });
    out.push({ file: artifacts.mac.dmg, key: macKey(version, arch, artifacts.mac.dmg) });
  }
  if (artifacts.windows) {
    out.push({ file: artifacts.windows.updater, key: winKey(version, artifacts.windows.updater) });
  }
  return out;
}

/** Rows for the desktop_releases table. signatures is { mac, windows } (the .sig contents). */
export function releaseRows(version, channel, artifacts, signatures, notes, pubDate) {
  const rows = [];
  const base = { version, channel, notes: notes ?? "", pub_date: pubDate };
  if (artifacts.mac) {
    const arch = artifacts.mac.arch ?? "universal";
    const file_key = macKey(version, arch, artifacts.mac.updater);
    const arches = arch === "universal" ? ["x86_64", "aarch64"] : [arch];
    for (const a of arches) {
      rows.push({ ...base, target: "darwin", arch: a, file_key, signature: signatures.mac });
    }
  }
  if (artifacts.windows) {
    rows.push({
      ...base,
      target: "windows",
      arch: "x86_64",
      file_key: winKey(version, artifacts.windows.updater),
      signature: signatures.windows,
    });
  }
  return rows;
}

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

export function upsertSql(row) {
  return (
    `INSERT INTO desktop_releases (version, channel, target, arch, file_key, signature, notes, pub_date) ` +
    `VALUES (${q(row.version)}, ${q(row.channel)}, ${q(row.target)}, ${q(row.arch)}, ${q(row.file_key)}, ${q(row.signature)}, ${q(row.notes)}, ${q(row.pub_date)}) ` +
    `ON CONFLICT(version, target, arch) DO UPDATE SET channel = excluded.channel, file_key = excluded.file_key, ` +
    `signature = excluded.signature, notes = excluded.notes, pub_date = excluded.pub_date`
  );
}

/** Databases a release is written to. Stable goes to both so the beta server also sees it. */
export function dbTargets(channel) {
  const preview = { name: "pm-preview", envArgs: ["--env", "preview"] };
  if (channel === "stable") return [{ name: "pm-prod", envArgs: [] }, preview];
  if (channel === "beta") return [preview];
  throw new Error(`Channel must be beta or stable, got "${channel}".`);
}

/** Server that hosts the installer files for a channel. */
export function downloadBase(channel) {
  if (channel === "stable") return PROD_URL;
  if (channel === "beta") return PREVIEW_URL;
  throw new Error(`Channel must be beta or stable, got "${channel}".`);
}

// ---- Release planning (GitHub Actions) ----

/** Beta version for a CI run, e.g. 0.2.1 and run 4 -> 0.2.1-beta.4. */
export function betaVersion(base, runNumber) {
  const n = Number(runNumber);
  if (!Number.isInteger(n) || n < 1) throw new Error(`Run number must be a whole number of 1 or more, got "${runNumber}".`);
  if (!/^\d+\.\d+\.\d+$/.test(String(base))) throw new Error(`Base version must be plain X.Y.Z, got "${base}".`);
  return `${base}-beta.${n}`;
}

/**
 * Decides whether a push should build and release.
 * Returns { release, version, reason }. Skipping is a normal answer, not an error.
 */
export function planRelease({ channel, base, alreadyStable, runNumber }) {
  if (!["beta", "stable"].includes(channel)) throw new Error(`Channel must be beta or stable, got "${channel}".`);
  if (!/^\d+\.\d+\.\d+$/.test(String(base))) {
    throw new Error(`The app version must be plain X.Y.Z for automatic releases, got "${base}".`);
  }
  if (channel === "stable") {
    if (alreadyStable) {
      return {
        release: false,
        version: base,
        reason: `Version ${base} is already released. Bump it with npm run app:version -- <next> to release again.`,
      };
    }
    return { release: true, version: base, reason: `Releasing ${base} as stable.` };
  }
  if (alreadyStable) {
    return {
      release: false,
      version: base,
      reason: `Version ${base} is already stable, so betas of it would never be offered. Bump the version to make new betas.`,
    };
  }
  const version = betaVersion(base, runNumber);
  return { release: true, version, reason: `Releasing ${version} as beta.` };
}
