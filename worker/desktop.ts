import { Hono } from "hono";
import { compareSemver, parseSemver } from "../shared/desktop/semver";
import { ApiError } from "./errors";
import type { AppEnv } from "./types";

const TARGETS = ["darwin", "windows", "linux"];
const ARCHES = ["x86_64", "aarch64"];

interface ReleaseRow {
  version: string;
  file_key: string;
  signature: string;
  notes: string;
  pub_date: string;
}

/**
 * Desktop app routes. Outside /api and outside login on purpose: the files contain no data
 * and the updater cannot sign in.
 */
export const desktop = new Hono<AppEnv>();

// Sign-in landing page. NOT under the Access bypass paths (/desktop/update/*, /desktop/files/*),
// so Cloudflare Access makes the visitor sign in before this runs. The desktop app opens it in a
// sign-in window and reads the Access cookie once the page has loaded. It carries no data.
desktop.get("/signed-in", (c) =>
  c.html(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Signed in</title></head><body><p>Signed in. You can close this window.</p></body></html>',
    200,
    { "Cache-Control": "no-store" },
  ),
);

desktop.get("/update/:target/:arch/:currentVersion", async (c) => {
  const { target, arch, currentVersion } = c.req.param();
  if (!TARGETS.includes(target)) throw new ApiError("bad_request", "Unknown target.");
  if (!ARCHES.includes(arch)) throw new ApiError("bad_request", "Unknown arch.");
  if (!parseSemver(currentVersion)) throw new ApiError("bad_request", "Current version is not a valid version.");

  // Unknown channel falls back to stable. Beta sees both channels.
  const channels = c.req.query("channel") === "beta" ? ["beta", "stable"] : ["stable"];
  const { results } = await c.env.DB.prepare(
    `SELECT version, file_key, signature, notes, pub_date FROM desktop_releases
     WHERE target = ? AND arch = ? AND channel IN (${channels.map(() => "?").join(", ")})`,
  )
    .bind(target, arch, ...channels)
    .all<ReleaseRow>();

  let best: ReleaseRow | null = null;
  for (const row of results) {
    if (!best || (compareSemver(row.version, best.version) ?? 0) > 0) best = row;
  }
  if (!best || (compareSemver(best.version, currentVersion) ?? 0) <= 0) return c.body(null, 204);

  const origin = new URL(c.req.url).origin;
  return c.json({
    version: best.version,
    notes: best.notes,
    pub_date: best.pub_date,
    url: `${origin}/desktop/files/${best.file_key.split("/").map(encodeURIComponent).join("/")}`,
    signature: best.signature,
  });
});

desktop.get("/files/*", async (c) => {
  let key: string;
  try {
    key = decodeURIComponent(new URL(c.req.url).pathname.slice("/desktop/files/".length));
  } catch {
    throw new ApiError("not_found", "Not found.");
  }
  if (key === "" || key.split("/").includes("..")) throw new ApiError("not_found", "Not found.");
  const obj = await c.env.DESKTOP_FILES.get(key);
  if (!obj) throw new ApiError("not_found", "Not found.");
  const headers = new Headers({
    "Content-Type": "application/octet-stream",
    "Content-Length": String(obj.size),
    ETag: obj.httpEtag,
    // File keys are per release, so the bytes behind a key do not change.
    "Cache-Control": "public, max-age=86400",
  });
  return new Response(obj.body, { headers });
});
