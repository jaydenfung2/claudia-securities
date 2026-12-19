// Umbrella pre-push verification runner for humans and agents.
// Usage:
//   npm run verify:prepush          -> Layer 1 (static+unit+Rust) + Layer 2 (live sources) + build
//   npm run verify:prepush -- --e2e -> also runs Layer 3 (local D1 + Vite + Playwright live UI smoke test)
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
const withE2e = process.argv.includes("--e2e");

function run(label, cmd, args) {
  console.log(`\n==================== ${label} ====================`);
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell: cmd.endsWith(".cmd") });
  if (r.error || r.status !== 0) {
    if (r.error) console.error(r.error.message);
    console.error(`\nverify:prepush FAILED at: ${label}`);
    process.exit(r.status ?? 1);
  }
}

run("Layer 1: Static, Parity, Vitest & Rust Tests", process.execPath, ["scripts/verify-static.mjs"]);
run("Layer 2: Live External Source Contract Tests", process.execPath, ["scripts/verify-live-sources.mjs"]);
run("Production Build (Worker + Client)", npmBin, ["run", "build"]);
if (withE2e) {
  run("Layer 3: Full-Stack Local D1 + Playwright UI E2E", process.execPath, ["scripts/verify-e2e.mjs"]);
}

console.log("\nALL PRE-PUSH VERIFICATION LAYERS PASSED.");
