// Builds the desktop app for this computer. Run with: npm run app:build
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keyFile, desktopDir, promptHidden, pubkeyFile, srcTauri, tauri } from "./_util.mjs";

const bundles = { darwin: "app,dmg", win32: "nsis", linux: "deb" }[process.platform];
if (!bundles) {
  console.error(`Unsupported platform ${process.platform}.`);
  process.exit(1);
}

const args = ["build", "--bundles", bundles];
const env = { ...process.env };

if (existsSync(pubkeyFile)) {
  const pubkey = readFileSync(pubkeyFile, "utf8").trim();
  if (!env.TAURI_SIGNING_PRIVATE_KEY) {
    if (!existsSync(keyFile)) {
      console.error(
        `desktop/updater-pubkey.txt exists, so updater artifacts must be signed.\n` +
          `Set TAURI_SIGNING_PRIVATE_KEY or put the key at ${keyFile} (create it with npm run app:keys).`,
      );
      process.exit(1);
    }
    env.TAURI_SIGNING_PRIVATE_KEY = keyFile;
  }
  if (env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD === undefined) {
    env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = await promptHidden("Update key password (typing is hidden): ");
  }
  const config = { plugins: { updater: { pubkey } }, bundle: { createUpdaterArtifacts: true } };
  const configPath = join(mkdtempSync(join(tmpdir(), "claudia-tauri-")), "updater.json");
  writeFileSync(configPath, JSON.stringify(config));
  args.push("--config", configPath);
  console.log("Building with signed update artifacts.");
} else {
  console.log(
    "Note: desktop/updater-pubkey.txt not found. Building WITHOUT update artifacts.\n" +
      "This build will not be able to update itself. Run npm run app:keys once to set that up.",
  );
}

const result = tauri(args, { cwd: desktopDir, env });
if (result.status !== 0) process.exit(result.status ?? 1);

console.log(`\nDone. Outputs are under ${join(srcTauri, "target", "release", "bundle")}`);
console.log("  mac: macos/ (the .app) and dmg/   windows: nsis/   linux: deb/");
