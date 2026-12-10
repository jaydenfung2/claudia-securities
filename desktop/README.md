# Claudia Securities desktop app

A small Mac and Windows app built with Tauri 2. It opens the hosted web terminal from a server address you choose, and it checks that same server for signed updates. There is no copy of the terminal inside the app. All the real work happens on the server.

The remote page gets no access to the computer. Only the bundled connect page (in `desktop/ui/`) can talk to the app. The page only knows the app version and platform through `window.__CLAUDIA_APP__`.

## Installing (unsigned builds)

These builds are not signed with an Apple or Microsoft certificate, so each system warns you the first time.

- Mac. Open the .dmg and drag the app to Applications. Try to open it once, then go to System Settings > Privacy and Security, scroll down and press Open Anyway.
- Windows. Run the installer. When SmartScreen appears, press More info, then Run anyway. It installs for your user only, so it does not ask for admin rights.

On first launch the app connects to `http://localhost:5173`. Change it under Claudia Securities > Server settings.

## Development loop

1. In one terminal, run `npm run dev` from the repository root. This serves the terminal at http://localhost:5173.
2. In another terminal, run `npm run app:dev`. The app opens and connects to the dev server.

You need Rust installed (https://rustup.rs). On Linux you also need the WebKitGTK development packages.

Settings are saved in the app config folder as `settings.json`.

## Update keys (once, on your own Mac)

Updates are verified with a key pair. Run `npm run app:keys` yourself. It creates `~/.claudia-securities/updater.key`, copies the public half to `desktop/updater-pubkey.txt`, and can upload the secrets to GitHub if the GitHub CLI is installed.

- Back up the key file and its password in a password manager. If either is lost, installed copies can never update again.
- Commit `desktop/updater-pubkey.txt`. It is public. Never commit the key file.
- Do not run the command again with `--force` unless you accept that everyone must reinstall by hand.

Until the public key file exists, builds work but have no update ability, and the app skips update checks.

## Releasing

1. Change the version in `desktop/src-tauri/tauri.conf.json` and `desktop/src-tauri/Cargo.toml`.
2. Commit, then tag and push, for example `git tag desktop-v0.2.0 && git push origin desktop-v0.2.0`.
3. The Desktop release workflow builds Mac (universal) and Windows and attaches them to a draft GitHub release. Check it, then publish it.
4. Once Cloudflare is set up, upload the built files and signatures to the `pm-desktop` R2 bucket and add rows to `desktop_releases`, so the update endpoint offers them. This step is not automated yet. Locally, `npm run app:publish:local` does it for the dev server.

You can also build on your own computer with `npm run app:build`. Outputs land in `desktop/src-tauri/target/release/bundle`.

GitHub bills macOS runner minutes at about six times the Windows rate, which is why moving builds off GitHub is on the to-do list.

## Testing an update locally

Installed builds only accept updates over https, so the full install and restart test has to wait for the Cloudflare server. Until then you can test each half locally.

1. Run `npm run app:keys` (skip if already done), then `npm run app:build`.
2. Run `npm run app:publish:local -- --channel beta --notes "Test update"`. This puts the file and signature into the local dev server's storage, in `.wrangler/state`.
3. Run `npm run dev` and open `http://localhost:5173/desktop/update/darwin/aarch64/0.0.1?channel=beta`. It should show the new version. A version equal to or newer than the release gives an empty 204 answer.
4. To see the app find it, lower the version in `desktop/src-tauri/tauri.conf.json`, run `npm run app:dev`, set the channel to Beta in Server settings and choose Check for updates. Development runs allow plain http with a warning. Put the version back afterwards.
