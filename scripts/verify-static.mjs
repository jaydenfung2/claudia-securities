// Layer 1 static + unit + Rust verification runner (cross-platform, parallel).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const cargoBin = join(homedir(), ".cargo", "bin", process.platform === "win32" ? "cargo.exe" : "cargo");
const env = {
  ...process.env,
  PATH: `${join(homedir(), ".cargo", "bin")}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`,
};

function runTask({ label, cmd, args }) {
  return new Promise((resolveTask) => {
    const start = Date.now();
    const child = spawn(cmd, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", (err) => {
      const ms = Date.now() - start;
      console.error(`  FAIL  ${label} (${ms}ms) -> ${err.message}`);
      resolveTask({ label, ok: false, ms, stdout, stderr: `${stderr}\n${err.message}` });
    });
    child.on("close", (code) => {
      const ms = Date.now() - start;
      const ok = code === 0;
      console.log(`  ${ok ? "PASS" : "FAIL"}  ${label} (${ms}ms)`);
      resolveTask({ label, ok, ms, stdout, stderr });
    });
  });
}

const tasks = [
  { label: "TypeScript typecheck", cmd: process.execPath, args: ["scripts/typecheck.mjs"] },
  {
    label: "ESLint",
    cmd: process.execPath,
    args: ["node_modules/eslint/bin/eslint.js", "--cache", "--cache-location", "node_modules/.cache/eslint/.eslintcache", "--concurrency", "4", "."],
  },
  { label: "Gather D1 migrations", cmd: process.execPath, args: ["scripts/gather-migrations.mjs"] },
  { label: "Parity & WebView link guardrails", cmd: process.execPath, args: ["scripts/verify-parity.mjs"] },
  { label: "Vitest unit & API suite", cmd: process.execPath, args: ["node_modules/vitest/vitest.mjs", "run"] },
];

if (existsSync(cargoBin)) {
  tasks.push({
    label: "Rust desktop unit tests (cargo test)",
    cmd: cargoBin,
    args: ["test", "--manifest-path", "desktop/src-tauri/Cargo.toml"],
  });
} else {
  console.log("==> Rust desktop unit tests: SKIPPED (cargo not installed on this machine)");
}

console.log(`Running ${tasks.length} Layer 1 checks in parallel...\n`);
const t0 = Date.now();
const results = await Promise.all(tasks.map(runTask));
const failed = results.filter((r) => !r.ok);

if (failed.length > 0) {
  for (const r of failed) {
    console.error(`\n--- ${r.label} output ---`);
    if (r.stdout.trim()) console.error(r.stdout.trim());
    if (r.stderr.trim()) console.error(r.stderr.trim());
  }
  console.error(`\nLayer 1 (verify:static) FAILED (${failed.length}/${results.length} failed) in ${Date.now() - t0}ms.`);
  process.exit(1);
}

console.log(`\nLayer 1 (verify:static) PASSED (${results.length}/${results.length}) in ${Date.now() - t0}ms.`);
