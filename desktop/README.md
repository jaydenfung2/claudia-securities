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

## Update keys (once, on the owner's Mac)

Updates are verified with a key pair. Only the owner (Jayden) holds the private key.

- Run `npm run app:keys` on your own Mac. It creates `~/.claudia-securities/updater.key` and copies the public half to `desktop/updater-pubkey.txt`.
- The private key stays on that Mac. It never goes to GitHub or anywhere else. Back up the key file and its password in a password manager. If either is lost, installed copies can never update again.
- Commit `desktop/updater-pubkey.txt`. It is public. Never commit the key file.
- Do not run the command again with `--force` unless you accept that everyone must reinstall by hand.
- Building the app does not need the key. The public key is built into the app so it can check updates. The key is used only by `npm run app:release`.

Until the public key file exists, builds work but have no update ability, and the app skips update checks.

## Releasing

Nothing is built on GitHub. Anyone can build the app on their own computer and upload it. Only the owner signs and releases it.

1. **Bump the version.** On `experimental`, run `npm run app:version -- 0.2.1` (or `0.2.1-beta.1` for a beta only version). Commit and push. The upload step refuses if you have uncommitted changes, so the build always matches a commit.
2. **Build and upload.** On a Mac, run `npm run app:build`. It makes one app for both Apple Silicon and Intel, so it needs both Rust targets (if they are missing it prints the `rustup target add` command to run). On a Windows PC, run `npm run app:build` there too. Then run `npm run app:upload`. This needs the GitHub CLI (`gh`) signed in with `gh auth login`. The files go into a draft GitHub release called `desktop-v0.2.1`. A Mac and a Windows build can go into the same draft. No key is needed for any of this.
3. **Release.** The owner runs `npm run app:release -- --version 0.2.1 --channel beta` on his Mac. It downloads the draft, signs the update files with the local key (it asks for the key password), uploads them to Cloudflare and records the release. Use `--channel stable` once the code is on `main` and the owner approves. Add `--dry-run` to see what it would do without signing or uploading. The GitHub release stays a draft, with a note of when it was released.

Things to know:

- A version with a dash, such as `0.2.1-beta.1`, can only go to beta.
- Beta goes to the experimental server (pm-terminal-preview). Stable goes to both servers, so beta testers get it too.
- Testers on the experimental server need Access bypass rules for `/desktop/update/*` and `/desktop/files/*` there, or their apps cannot fetch updates.
- The owner is signing a build made on someone else's computer. Only accept uploads from people the owner trusts, and check the commit shown in the draft release notes.
- A release with only one platform is allowed, but the script warns which platform is missing. If you build on one chip only (`npm run app:build -- --native`), the release covers that chip only.
- Installs are still unsigned by Apple and Microsoft (see Installing above).
- `npm run app:publish` is the lower level script that `app:release` uses. It takes a folder of already signed files and has a `--dry-run` option.
- Linux builds are for local testing only and cannot be uploaded.

## Testing an update locally

Installed builds only accept updates over https, so the full install and restart test has to wait for the Cloudflare server. Until then you can test each half locally.

1. Run `npm run app:keys` (skip if already done), then build. `npm run app:build` does not make signed update files, so sign the file by hand with `node node_modules/@tauri-apps/cli/tauri.js signer sign -f ~/.claudia-securities/updater.key <the .app.tar.gz>`. Make the .app.tar.gz with `tar -czf` from the .app in `bundle/macos`.
2. Run `npm run app:publish:local -- --channel beta --notes "Test update"`. This puts the file and signature into the local dev server's storage, in `.wrangler/state`.
3. Run `npm run dev` and open `http://localhost:5173/desktop/update/darwin/aarch64/0.0.1?channel=beta`. It should show the new version. A version equal to or newer than the release gives an empty 204 answer.
4. To see the app find it, lower the version in `desktop/src-tauri/tauri.conf.json`, run `npm run app:dev`, set the channel to Beta in Settings and choose Check for updates. Development runs allow plain http with a warning. Put the version back afterwards.
