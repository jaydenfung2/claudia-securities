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
  const features = readdirSync(featuresDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const f of features) sources.push({ name: f, dir: join(featuresDir, f, "migrations") });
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
