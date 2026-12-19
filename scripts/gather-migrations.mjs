// Gathers migrations into root migrations/: core first, then features by name.
// Files are prefixed so wrangler (which sorts by filename) applies them in order.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const out = join(root, "migrations");

const sqlFiles = (dir) =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".sql")).sort() : [];

const existingSeq = new Map();
let maxExisting = 0;
if (existsSync(out)) {
  for (const file of sqlFiles(out)) {
    const m = /^(\d{4})_(.+)$/.exec(file);
    if (!m) continue;
    const seq = Number(m[1]);
    if (Number.isInteger(seq) && seq > 0) {
      existingSeq.set(m[2], seq);
      if (seq > maxExisting) maxExisting = seq;
    }
  }
}

const sources = [{ name: "core", dir: join(root, "core", "migrations") }];
const featuresDir = join(root, "features");
if (existsSync(featuresDir)) {
  const groups = readdirSync(featuresDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const g of groups) {
    const groupDir = join(featuresDir, g);
    // Support both features/<group>/<feature>/migrations and legacy features/<feature>/migrations.
    const direct = join(groupDir, "migrations");
    if (existsSync(direct)) sources.push({ name: g, dir: direct });
    const feats = readdirSync(groupDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== "migrations")
      .map((d) => d.name)
      .sort();
    for (const f of feats) {
      const mdir = join(groupDir, f, "migrations");
      if (existsSync(mdir)) sources.push({ name: f, dir: mdir });
    }
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

let nextSeq = maxExisting + 1;
const planned = [];
for (const { name, dir } of sources) {
  for (const file of sqlFiles(dir)) {
    const key = `${name}_${file.replace(/^\d+_/, "")}`;
    const seq = existingSeq.get(key) ?? nextSeq++;
    planned.push({ src: join(dir, file), label: join(name, file), seq, key });
  }
}
planned.sort((a, b) => a.seq - b.seq);

for (const item of planned) {
  const target = `${String(item.seq).padStart(4, "0")}_${item.key}`;
  cpSync(item.src, join(out, target));
  console.log(`${item.label} -> migrations/${target}`);
}
console.log(`Gathered ${planned.length} migration(s).`);
