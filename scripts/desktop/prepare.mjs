// Builds the screens the desktop app bundles into desktop/.bundle (Tauri's frontendDist):
// the web client from `vite build` (dist/client) plus the Settings page from desktop/ui.
// Run by Tauri before `tauri build` (build.beforeBuildCommand). Safe to run by hand.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { desktopDir, root } from "./_util.mjs";

const vite = join(root, "node_modules", "vite", "bin", "vite.js");
if (!existsSync(vite)) {
  console.error("Vite is not installed. Run npm ci first.");
  process.exit(1);
}
const build = spawnSync(process.execPath, [vite, "build"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, CLAUDIA_DESKTOP_CLIENT_ONLY: "1" },
});
if (build.status !== 0) process.exit(build.status ?? 1);

const client = join(root, "dist", "client");
if (!existsSync(join(client, "index.html"))) {
  console.error("vite build did not produce dist/client/index.html.");
  process.exit(1);
}
const bundle = join(desktopDir, ".bundle");
rmSync(bundle, { recursive: true, force: true });
cpSync(client, bundle, { recursive: true });
cpSync(join(desktopDir, "ui"), join(bundle, "desktop-ui"), { recursive: true });
console.log(`Bundled screens ready in ${bundle}`);

const channel = String(process.env.CLAUDIA_BUILD_CHANNEL ?? "").trim().toLowerCase();
if (["stable", "beta", "experimental"].includes(channel)) {
  const verify = spawnSync(
    process.execPath,
    [join(root, "scripts", "verify-release-metadata.mjs"), "--channel", channel, "--dir", "desktop/.bundle"],
    { cwd: root, stdio: "inherit" },
  );
  if (verify.status !== 0) process.exit(verify.status ?? 1);
}
