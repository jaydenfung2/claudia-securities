// Creates the updater signing key. Run this yourself, once, on your own Mac. Run with: npm run app:keys
// The key stays on this Mac only. Never upload it anywhere (GitHub included). Use --force only if you accept that existing installs can then never update.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { keyDir, keyFile, pubkeyFile, tauri } from "./_util.mjs";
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

console.log(`
Next steps
1. Back up ${keyFile} and its password in your password manager now.
   Lose either one and installed copies can never update again.
2. Commit desktop/updater-pubkey.txt. It is public and safe to commit.
3. Add the key to GitHub so Actions can sign releases. Under Settings > Secrets and variables > Actions, add:
   TAURI_SIGNING_PRIVATE_KEY           the contents of ${keyFile}
   TAURI_SIGNING_PRIVATE_KEY_PASSWORD  the password you just chose
   Never commit the key file.`);
