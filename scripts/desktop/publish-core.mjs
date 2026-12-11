// Uploads signed update files to R2 and records them in the release databases.
// Used by publish.mjs (a folder of already signed files) and release.mjs (download, sign, publish).
import { readFileSync } from "node:fs";
import { wrangler } from "./_util.mjs";
import {
  assertChannelAllowed,
  dbTargets,
  downloadBase,
  missingPlatformWarnings,
  plannedUploads,
  releaseRows,
  upsertSql,
} from "./release-lib.mjs";

const show = (args) => `wrangler ${args.map((a) => (/[\s'"]/.test(a) ? JSON.stringify(a) : a)).join(" ")}`;

/**
 * artifacts is the result of findArtifacts (mac or windows may be null).
 * With dryRun, wrangler is not run: the commands are printed, and missing .sig files become placeholders.
 * Returns { summary, rows, uploads }. Throws on any failure.
 */
export function publishCore({ channel, version, artifacts, notes = "", dryRun = false, log = console.log }) {
  assertChannelAllowed(version, channel);
  if (!artifacts.mac && !artifacts.windows) throw new Error("Nothing to publish: no Mac or Windows files.");
  for (const w of missingPlatformWarnings(artifacts)) log(w);

  const readSig = (p) => {
    try {
      return readFileSync(p, "utf8").trim();
    } catch (e) {
      if (dryRun) return "<signature>";
      throw e;
    }
  };
  const signatures = {
    mac: artifacts.mac ? readSig(artifacts.mac.sig) : undefined,
    windows: artifacts.windows ? readSig(artifacts.windows.sig) : undefined,
  };
  const uploads = plannedUploads(version, artifacts);
  const rows = releaseRows(version, channel, artifacts, signatures, notes, new Date().toISOString());

  const run = (args) => {
    if (dryRun) return log(show(args));
    const r = wrangler(args);
    if (r.status !== 0) throw new Error(`wrangler failed: wrangler ${args.slice(0, 3).join(" ")}`);
  };

  for (const u of uploads) {
    log(`Uploading ${u.file} as ${u.key}`);
    run(["r2", "object", "put", `pm-desktop/${u.key}`, "--file", u.file, "--remote"]);
  }
  for (const db of dbTargets(channel)) {
    log(`Recording ${version} in ${db.name}`);
    for (const row of rows) run(["d1", "execute", "DB", "--remote", ...db.envArgs, "--command", upsertSql(row)]);
  }

  const base = downloadBase(channel);
  const link = (file) => `${base}/desktop/files/${uploads.find((u) => u.file === file).key}`;
  const lines = [`## Desktop release${dryRun ? " (dry run)" : ""}`, "", `- Channel: ${channel}`, `- Version: ${version}`];
  if (artifacts.mac) lines.push(`- Mac installer (${artifacts.mac.arch}): ${link(artifacts.mac.dmg)}`);
  if (artifacts.windows) lines.push(`- Windows installer: ${link(artifacts.windows.updater)}`);
  for (const w of missingPlatformWarnings(artifacts)) lines.push(`- ${w}`);
  const summary = lines.join("\n");
  log(`\n${summary}\n`);
  return { summary, rows, uploads };
}
