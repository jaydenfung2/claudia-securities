// Cross-platform Cloudflare Worker deploy wrapper.
// Usage:
//   node scripts/deploy-worker.mjs <prod|preview> [--skip-migrate] [--dry-run] [--help]
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const wranglerBin = join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(`Usage: node scripts/deploy-worker.mjs <prod|preview> [options]

Options:
  --skip-migrate    Skip gathering and applying remote D1 migrations
  --dry-run         Validate wrangler.jsonc and print commands without mutating Cloudflare
  --help, -h        Show this help text`);
  process.exit(0);
}

const target = argv.find((a) => !a.startsWith("-"));
const skipMigrate = argv.includes("--skip-migrate");
const dryRun = argv.includes("--dry-run");

if (target !== "prod" && target !== "preview") {
  console.error('Target must be "prod" or "preview". Run with --help for usage.');
  process.exit(1);
}

if (target === "preview") {
  console.log(
    "Note: pm-terminal-preview is currently dormant and not used in day-to-day development.\n" +
      "      Use `npm run local:start` for experimental testing, or continue only if you need the fallback Worker.\n",
  );
}

function formatCmd(cmd, args, envPatch) {
  const prefix = envPatch
    ? Object.entries(envPatch)
        .map(([k, v]) => (v === undefined ? `(unset ${k})` : `${k}=${v}`))
        .join(" ") + " "
    : "";
  const formattedArgs = args.map((a) => (/[\s'"]/.test(a) ? JSON.stringify(a) : a)).join(" ");
  return `${prefix}${cmd} ${formattedArgs}`;
}

function run(label, cmd, args, { envPatch, shell = false, allowInDryRun = false } = {}) {
  console.log(`\n==> ${label}`);
  if (dryRun && !allowInDryRun) {
    console.log(`[dry-run] ${formatCmd(cmd, args, envPatch)}`);
    return;
  }
  const env = { ...process.env };
  if (envPatch) {
    for (const [k, v] of Object.entries(envPatch)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
  const r = spawnSync(cmd, args, { cwd: root, env, stdio: "inherit", shell });
  if (r.error || r.status !== 0) {
    if (r.error) console.error(r.error.message);
    console.error(`FAILED at: ${label}`);
    process.exit(r.status ?? 1);
  }
}

const configArgs = target === "preview" ? ["preview"] : [];
const migrateArgs =
  target === "preview"
    ? ["d1", "migrations", "apply", "DB", "--env", "preview", "--remote"]
    : ["d1", "migrations", "apply", "DB", "--remote"];
const buildEnvPatch =
  target === "preview"
    ? { CLOUDFLARE_ENV: "preview", CLAUDIA_BUILD_CHANNEL: "experimental" }
    : { CLOUDFLARE_ENV: undefined, CLAUDIA_BUILD_CHANNEL: "stable" };

// A. Always validate wrangler.jsonc first (safe in dry-run).
run("Validate wrangler.jsonc", process.execPath, [join(root, "scripts", "check-deploy-config.mjs"), ...configArgs], {
  allowInDryRun: true,
});

// B. Gather and apply remote D1 migrations.
if (!skipMigrate) {
  run("Gather D1 migrations", process.execPath, [join(root, "scripts", "gather-migrations.mjs")]);
  run(`Apply remote D1 migrations (${target})`, process.execPath, [wranglerBin, ...migrateArgs]);
}

// C. Build Worker and client bundle for the target environment.
run(`Build Worker and client (${target})`, npmBin, ["run", "build"], {
  envPatch: buildEnvPatch,
  shell: npmBin.endsWith(".cmd"),
});

// C2. Refuse to deploy if baked release metadata does not match the target channel.
run(
  `Verify release bundle metadata (${target})`,
  process.execPath,
  [
    join(root, "scripts", "verify-release-metadata.mjs"),
    "--channel",
    target === "preview" ? "experimental" : "stable",
    "--dir",
    "dist/client",
  ],
  { allowInDryRun: false },
);

// D. Deploy using the generated config WITHOUT CLOUDFLARE_ENV so wrangler never double-suffixes preview.
run(`Deploy Worker (${target})`, process.execPath, [wranglerBin, "deploy", "--config", "dist/pm_terminal/wrangler.json"], {
  envPatch: { CLOUDFLARE_ENV: undefined },
});

console.log(dryRun ? `\nDry run complete for ${target}. No remote changes were made.` : `\nDeployed ${target} Worker successfully.`);
