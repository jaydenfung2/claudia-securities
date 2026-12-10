// Creates the updater signing key. Run this yourself, once, on your own Mac. Run with: npm run app:keys
// Never run by CI. Use --force only if you accept that existing installs can then never update.
import { spawnSync } from "node:child_process";
import { copyFileSync, createReadStream, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { keyDir, keyFile, prompt, promptHidden, pubkeyFile, tauri } from "./_util.mjs";

const REPO = "jaydenfung2/claudia-securities";
const force = process.argv.includes("--force");

if (existsSync(keyFile) && !force) {
  console.error(
    `A key already exists at ${keyFile}. Refusing to replace it.\n\n` +
      `If you replace it, every copy of the app already installed will refuse all future updates.\n` +
      `Those people would need to install the app again by hand. Run with --force only if you are sure.`,
  );
  process.exit(1);
}
if (existsSync(keyFile) && force) {
  console.warn(
    "WARNING: replacing the existing key. Every installed copy of the app will NEVER be able to update again.\n",
  );
}

mkdirSync(keyDir, { recursive: true });
console.log("Generating the key. You will be asked to choose a password. Keep it safe.\n");
const gen = tauri(["signer", "generate", "-w", keyFile, ...(force ? ["--force"] : [])]);
if (gen.status !== 0 || !existsSync(`${keyFile}.pub`)) {
  console.error("Key generation failed.");
  process.exit(gen.status || 1);
}
copyFileSync(`${keyFile}.pub`, pubkeyFile);
console.log(`\nPublic key copied to desktop/updater-pubkey.txt.`);

const ghCandidates = ["gh", join(homedir(), ".local", "gh", "bin", "gh")];
const gh = ghCandidates.find((c) => spawnSync(c, ["--version"], { stdio: "ignore" }).status === 0);
if (gh) {
  const answer = (await prompt(`GitHub CLI found. Upload the key and password to ${REPO} secrets? (y/N) `)).toLowerCase();
  if (answer === "y" || answer === "yes") {
    const key = spawnSync(gh, ["secret", "set", "TAURI_SIGNING_PRIVATE_KEY", "-R", REPO], {
      stdio: [createReadStream(keyFile), "inherit", "inherit"],
    });
    const password = await promptHidden("Key password (typing is hidden): ");
    const pw = spawnSync(gh, ["secret", "set", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD", "-R", REPO], {
      input: password,
      stdio: ["pipe", "inherit", "inherit"],
    });
    if (key.status !== 0 || pw.status !== 0) console.error("One of the secrets failed to upload. Check gh auth status.");
  }
} else {
  console.log("GitHub CLI not found. Add the secrets yourself in the repository settings (see desktop/README.md).");
}

console.log(`
Next steps
1. Back up ${keyFile} and its password in your password manager now.
   Lose either one and installed copies can never update again.
2. Commit desktop/updater-pubkey.txt. It is public and safe to commit.
3. Never commit the key file itself.`);
