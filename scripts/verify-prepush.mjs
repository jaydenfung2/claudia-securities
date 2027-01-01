// Umbrella pre-push verification runner for humans and agents (parallelised).
// Usage:
//   npm run verify:prepush          -> Phase 1 (static+live HTTP) + Phase 2 (build+live Rust)
//   npm run verify:prepush -- --e2e -> also runs Layer 3 (local D1 + Vite + Playwright live UI smoke test)
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const viteBin = join(root, "node_modules", "vite", "bin", "vite.js");
const withE2e = process.argv.includes("--e2e");

function runTask(label, cmd, args) {
  return new Promise((resolveTask) => {
    const start = Date.now();
    const child = spawn(cmd, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", (err) => {
      resolveTask({ label, ok: false, code: 1, ms: Date.now() - start, stdout, stderr: `${stderr}\n${err.message}` });
    });
    child.on("close", (code) => {
      resolveTask({ label, ok: code === 0, code: code ?? 1, ms: Date.now() - start, stdout, stderr });
    });
  });
}

async function runPhase(phaseName, tasks) {
  console.log(`\n==================== ${phaseName} ====================`);
  const phaseStart = Date.now();
  const results = await Promise.all(tasks.map((t) => runTask(t.label, t.cmd, t.args)));
  let failed = false;
  for (const r of results) {
    console.log(`\n--- ${r.label} [${r.ok ? "PASS" : "FAIL"} in ${r.ms}ms] ---`);
    if (r.stdout.trim()) console.log(r.stdout.trim());
    if (r.stderr.trim()) console.error(r.stderr.trim());
    if (!r.ok) failed = true;
  }
  console.log(`\n${phaseName} finished in ${Date.now() - phaseStart}ms.`);
  if (failed) {
    console.error(`\nverify:prepush FAILED in: ${phaseName}`);
    process.exit(1);
  }
}

const totalStart = Date.now();

// Phase 1 avoids concurrent cargo invocations (static runs cargo test; live HTTP uses --skip-rust).
await runPhase("Phase 1: Layer 1 Static + Layer 2 Live HTTP", [
  { label: "Layer 1: Static, Parity, Vitest & Rust Tests", cmd: process.execPath, args: ["scripts/verify-static.mjs"] },
  { label: "Layer 2: Live External Source HTTP Probes", cmd: process.execPath, args: ["scripts/verify-live-sources.mjs", "--skip-rust"] },
]);

// Phase 2 runs Vite build (typecheck already passed in Layer 1) alongside Rust live reqwest tests.
await runPhase("Phase 2: Production Build + Layer 2 Live Rust", [
  { label: "Production Build (Worker + Client)", cmd: process.execPath, args: [viteBin, "build"] },
  { label: "Layer 2: Rust Live reqwest Tests", cmd: process.execPath, args: ["scripts/verify-live-sources.mjs", "--rust-only"] },
]);

if (withE2e) {
  await runPhase("Phase 3: Full-Stack Local D1 + Playwright UI E2E", [
    { label: "Layer 3: Full-Stack Local D1 + Playwright UI E2E", cmd: process.execPath, args: ["scripts/verify-e2e.mjs"] },
  ]);
}

console.log(`\nALL PRE-PUSH VERIFICATION LAYERS PASSED in ${Date.now() - totalStart}ms.`);
