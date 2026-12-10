// Puts a built update into the LOCAL dev server so you can test updating.
// Usage: npm run app:publish:local -- --channel beta --notes "What changed"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { root, srcTauri, wrangler } from "./_util.mjs";

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const channel = opt("channel", "beta");
const notes = opt("notes", "");
if (!["beta", "stable"].includes(channel)) {
  console.error("--channel must be beta or stable.");
  process.exit(1);
}

// Same directory the dev server uses (vite.config.ts persistState). Passed explicitly so both agree.
const persist = join(root, ".wrangler", "state");

const version = JSON.parse(readFileSync(join(srcTauri, "tauri.conf.json"), "utf8")).version;
const target = { darwin: "darwin", win32: "windows", linux: "linux" }[process.platform];
const hostArch = { x64: "x86_64", arm64: "aarch64" }[process.arch];
if (!target || !hostArch) {
  console.error(`Unsupported host ${process.platform}/${process.arch}.`);
  process.exit(1);
}

// Updater artifacts per platform, best first. Each needs a matching .sig next to it.
const patterns = {
  darwin: [/\.app\.tar\.gz$/],
  windows: [/-setup\.exe$/],
  linux: [/\.AppImage$/, /\.deb$/],
}[target];

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const targetDir = join(srcTauri, "target");
const files = existsSync(targetDir)
  ? walk(targetDir).filter((f) => /[\\/]release[\\/]bundle[\\/]/.test(f))
  : [];
let artifact;
for (const pattern of patterns) {
  const hits = files
    .filter((f) => pattern.test(f) && files.includes(`${f}.sig`))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (hits.length) {
    artifact = hits[0];
    break;
  }
}
if (!artifact) {
  console.error(
    "No signed update artifact found under desktop/src-tauri/target. Create the key (npm run app:keys) and build (npm run app:build) first.",
  );
  process.exit(1);
}

const universal = artifact.includes("universal-apple-darwin");
const arches = universal ? ["x86_64", "aarch64"] : [hostArch];
const safeName = basename(artifact).replace(/[^A-Za-z0-9._-]+/g, "_");
const fileKey = `${version}/${target}-${universal ? "universal" : hostArch}/${safeName}`;
const signature = readFileSync(`${artifact}.sig`, "utf8").trim();

console.log(`Uploading ${basename(artifact)} as ${fileKey}`);
const up = wrangler(["r2", "object", "put", `pm-desktop/${fileKey}`, "--file", artifact, "--local", "--persist-to", persist]);
if (up.status !== 0) process.exit(up.status ?? 1);

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const pubDate = new Date().toISOString();
for (const arch of arches) {
  const sql =
    `INSERT INTO desktop_releases (version, channel, target, arch, file_key, signature, notes, pub_date) ` +
    `VALUES (${q(version)}, ${q(channel)}, ${q(target)}, ${q(arch)}, ${q(fileKey)}, ${q(signature)}, ${q(notes)}, ${q(pubDate)}) ` +
    `ON CONFLICT(version, target, arch) DO UPDATE SET channel = excluded.channel, file_key = excluded.file_key, ` +
    `signature = excluded.signature, notes = excluded.notes, pub_date = excluded.pub_date`;
  const r = wrangler(["d1", "execute", "DB", "--local", "--persist-to", persist, "--command", sql]);
  if (r.status !== 0) process.exit(r.status ?? 1);
}
console.log(`\nPublished ${version} (${channel}) for ${target} ${arches.join(", ")} to the local dev server.`);
console.log("Start the server with npm run dev. An older installed app will offer this update.");
