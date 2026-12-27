// One-command local development and testing runner (cross-platform).
// Usage:
//   node scripts/local-dev.mjs [--desktop] [--reset] [--reset-only] [--seed=demo|local|none] [--help]
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const persistDir = join(root, ".wrangler", "state");
const wranglerBin = join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const viteBin = join(root, "node_modules", "vite", "bin", "vite.js");
const tauriBin = join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
const devUrl = "http://localhost:5173";

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(`Usage: node scripts/local-dev.mjs [options]

Starts the local Claudia Securities stack on ${devUrl}.
Automatically creates .dev.vars if missing, applies local D1 migrations, and seeds
an empty database before starting Vite.

Options:
  --desktop                 Also wait for the server and launch Tauri desktop dev mode
  --reset                   Wipe .wrangler/state, re-migrate, and re-seed before starting
  --reset-only              Wipe .wrangler/state, re-migrate, and re-seed, then exit
  --seed=demo|local|none    Seed file when empty or resetting (default: demo)
  --help, -h                Show this help text`);
  process.exit(0);
}

const withDesktop = argv.includes("--desktop");
const resetOnly = argv.includes("--reset-only");
const reset = resetOnly || argv.includes("--reset");
const seedArg = argv.find((a) => a.startsWith("--seed="));
const seedMode = seedArg ? seedArg.slice("--seed=".length) : "demo";

const SEED_FILES = {
  demo: join(root, "core", "seed", "demo-seed.sql"),
  local: join(root, "core", "seed", "local-seed.sql"),
  none: null,
};
if (!(seedMode in SEED_FILES)) {
  console.error(`Invalid --seed value "${seedMode}". Use demo, local, or none.`);
  process.exit(1);
}

function runNode(label, script, args, opts = {}) {
  console.log(`\n==> ${label}`);
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd: opts.cwd ?? root,
    stdio: opts.capture ? ["inherit", "pipe", "inherit"] : "inherit",
    encoding: opts.capture ? "utf8" : undefined,
  });
  if (r.error || r.status !== 0) {
    if (r.error) console.error(r.error.message);
    console.error(`FAILED at: ${label}`);
    process.exit(r.status ?? 1);
  }
  return r;
}

function killTree(child) {
  if (!child || child.killed || !child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
  } else {
    try {
      child.kill("SIGTERM");
    } catch {
      // already exited
    }
  }
}

async function waitForHealth(url, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // server still starting
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Dev server did not respond at ${url}/api/health within ${timeoutMs}ms.`);
}

// 1. Ensure .dev.vars exists (never overwrite an existing one).
const devVarsPath = join(root, ".dev.vars");
const devVarsExample = join(root, ".dev.vars.example");
if (!existsSync(devVarsPath) && existsSync(devVarsExample)) {
  copyFileSync(devVarsExample, devVarsPath);
  console.log("Created local .dev.vars from .dev.vars.example (git-ignored).");
}

// 2. Optionally wipe local D1/R2 state for a clean sandbox.
if (reset) {
  console.log(`\n==> Resetting local state at ${persistDir}`);
  rmSync(persistDir, { recursive: true, force: true });
}

// 3. Gather and apply local D1 migrations.
runNode("Gather D1 migrations", join(root, "scripts", "gather-migrations.mjs"), []);
runNode("Apply local D1 migrations", wranglerBin, [
  "d1",
  "migrations",
  "apply",
  "DB",
  "--local",
  "--persist-to",
  persistDir,
]);

// 4. Seed local D1 if empty or after a reset.
const seedFile = SEED_FILES[seedMode];
if (seedFile) {
  let shouldSeed = reset;
  if (!shouldSeed) {
    const check = runNode(
      "Check local database seed state",
      wranglerBin,
      [
        "d1",
        "execute",
        "DB",
        "--local",
        "--persist-to",
        persistDir,
        "--json",
        "--command",
        "SELECT COUNT(*) AS n FROM users",
      ],
      { capture: true },
    );
    let count = NaN;
    try {
      const parsed = JSON.parse(check.stdout);
      count = Number((Array.isArray(parsed) ? parsed[0] : parsed)?.results?.[0]?.n);
    } catch {
      console.error(`Could not parse wrangler JSON output:\n${String(check.stdout).slice(0, 400)}`);
      process.exit(1);
    }
    shouldSeed = Number.isFinite(count) && count === 0;
  }

  if (shouldSeed) {
    runNode(`Seed local D1 (${seedMode})`, wranglerBin, [
      "d1",
      "execute",
      "DB",
      "--local",
      "--persist-to",
      persistDir,
      "--file",
      seedFile,
    ]);
  } else {
    console.log("Local D1 already contains users; skipping seed.");
  }
}

if (resetOnly) {
  console.log(`\nLocal database reset complete (seed: ${seedMode}).`);
  process.exit(0);
}

// 5. Launch Vite (and optionally Tauri dev after /api/health responds).
console.log(`\n==> Starting Vite dev server on ${devUrl}`);
const vite = spawn(process.execPath, [viteBin], { cwd: root, stdio: "inherit" });
let desktop = null;
let shuttingDown = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (desktop) killTree(desktop);
  killTree(vite);
  process.exit(code);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

vite.on("exit", (code) => {
  if (!shuttingDown) shutdown(code ?? 0);
});

if (withDesktop) {
  if (!existsSync(tauriBin)) {
    console.error("The Tauri CLI is not installed. Run npm ci first.");
    shutdown(1);
  }
  try {
    await waitForHealth(devUrl);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    shutdown(1);
  }
  console.log("\n==> Starting Tauri desktop dev app (experimental profile & icon)");
  desktop = spawn(
    process.execPath,
    [tauriBin, "dev", "--config", join(root, "desktop", "src-tauri", "tauri.experimental.conf.json")],
    {
      cwd: join(root, "desktop"),
      stdio: "inherit",
    },
  );
  desktop.on("exit", (code) => {
    if (!shuttingDown) shutdown(code ?? 0);
  });
}
