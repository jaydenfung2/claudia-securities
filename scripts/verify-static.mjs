// Layer 1 static + unit + Rust verification runner (cross-platform).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
const cargoBin = join(homedir(), ".cargo", "bin", process.platform === "win32" ? "cargo.exe" : "cargo");
const env = { ...process.env, PATH: `${join(homedir(), ".cargo", "bin")}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}` };

function step(label, cmd, args) {
  console.log(`\n==> ${label}`);
  const r = spawnSync(cmd, args, { cwd: root, env, stdio: "inherit", shell: cmd.endsWith(".cmd") });
  if (r.error || r.status !== 0) {
    if (r.error) console.error(r.error.message);
    console.error(`FAILED at: ${label}`);
    process.exit(r.status ?? 1);
  }
}

step("TypeScript typecheck", npmBin, ["run", "typecheck"]);
step("ESLint", npmBin, ["run", "lint"]);
step("Gather D1 migrations", npmBin, ["run", "db:gather"]);
step("Parity & WebView link guardrails", process.execPath, ["scripts/verify-parity.mjs"]);
step("Vitest unit & API suite", npmBin, ["test"]);

if (existsSync(cargoBin)) {
  step("Rust desktop unit tests (cargo test)", cargoBin, ["test", "--manifest-path", "desktop/src-tauri/Cargo.toml"]);
} else {
  console.log("\n==> Rust desktop unit tests: SKIPPED (cargo not installed on this machine)");
}

console.log("\nLayer 1 (verify:static) PASSED.");
