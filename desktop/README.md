# Claudia Securities desktop app

A small Mac and Windows app built with Tauri 2. The terminal screens are bundled inside the app. Every network call goes through the app's native (Rust) layer. It asks our Cloudflare server only for shared data and writes, and it fetches outside data itself: SEC (data.sec.gov, www.sec.gov), Twelve Data and the Nasdaq Trader symbol files. The app also checks the server for signed updates.

Only the app's own windows (the terminal and Settings) can talk to the native layer, through named commands. The sign-in window loads a remote page and gets no commands. Links to other sites open in your normal browser. Writes are never queued offline.

## Signing in

Cloudflare Access (one-time PIN by email) is the only login. Choose Sign in from the app menu or Settings. A window opens on the server and shows the Access login. When it reaches the "Signed in" page the app keeps the Access token in your computer's keychain, closes the window and reloads the terminal. Sign out forgets the token. If the token expires, calls come back as 401 and the terminal asks you to sign in again.

## Settings

Open Settings from the app menu.

- Server address. Plain http is only accepted for localhost. Saving a different address signs you out of the old server.
- Update channel. Stable gets released builds. Beta is the experimental server's channel, for trying builds early.
- Twelve Data key. Paste your own key. It is stored only in the keychain (never in `settings.json`) and the page can only learn whether one is saved. The app adds it to Twelve Data requests itself.
- Sign in, Sign out and the app version.

SEC asks callers to identify themselves, so the app sends `Claudia Securities <your sign-in email>` as the User-Agent. The terminal gives the app that email after sign-in (`setContactEmail`). Until then SEC calls are refused with a clear message.

## Installing (unsigned builds)

These builds are not signed with an Apple or Microsoft certificate, so each system warns you the first time.

- Mac. Open the .dmg and drag the app to Applications. Try to open it once, then go to System Settings > Privacy and Security, scroll down and press Open Anyway.
- Windows. Run the installer. When SmartScreen appears, press More info, then Run anyway. It installs for your user only, so it does not ask for admin rights.

On first launch the app points at `http://localhost:5173`. Change the server address under Claudia Securities > Settings.

## Development loop

1. In one terminal, run `npm run dev` from the repository root. This serves the terminal at http://localhost:5173, and also a dev proxy for outside sources at `/ext/<source>/...` for plain browser work. Put `SEC_CONTACT_EMAIL` (or `DEV_USER_EMAIL`) and `TWELVE_DATA_API_KEY` in `.dev.vars`.
2. In another terminal, run `npm run app:dev`. The app opens the dev server's screens in its main window (still with the native layer, so server calls go to the server address in Settings, default http://localhost:5173), and serves the Settings page from `desktop/ui` through the dev server.

A production build (`npm run app:build`) first runs `scripts/desktop/prepare.mjs`, which builds the web client and copies it, plus the Settings page, into `desktop/.bundle` (not committed). The app bundles that folder.

You need Rust installed (https://rustup.rs). On Linux you also need the WebKitGTK development packages (libwebkit2gtk-4.1-dev, libsoup-3.0-dev, libjavascriptcoregtk-4.1-dev, librsvg2-dev, libssl-dev). Run the Rust tests with `cargo test` in `desktop/src-tauri`.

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
4. To see the app find it, lower the version in `desktop/src-tauri/tauri.conf.json`, run `npm run app:dev`, set the channel to Beta in Settings and choose Check for updates. Development runs allow plain http with a warning. Put the version back afterwards.
