// Gathers migrations into root migrations/: core first, then features by name.
// Files are prefixed so wrangler (which sorts by filename) applies them in order.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const out = join(root, "migrations");

const sqlFiles = (dir) =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".sql")).sort() : [];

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

let seq = 1;
for (const { name, dir } of sources) {
  for (const file of sqlFiles(dir)) {
    const target = `${String(seq++).padStart(4, "0")}_${name}_${file.replace(/^\d+_/, "")}`;
    cpSync(join(dir, file), join(out, target));
    console.log(`${join(name, file)} -> migrations/${target}`);
  }
}
console.log(`Gathered ${seq - 1} migration(s).`);
