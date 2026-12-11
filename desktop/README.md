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

Updates are verified with a key pair. Jayden creates it once.

- Run `npm run app:keys` on your own Mac. It creates `~/.claudia-securities/updater.key` and copies the public half to `desktop/updater-pubkey.txt`.
- Commit `desktop/updater-pubkey.txt`. It is public. Never commit the key file.
- Back up the key file and its password in a password manager. If either is lost, installed copies can never update again.
- Add the key to GitHub so Actions can sign releases. Under Settings > Secrets and variables > Actions, add `TAURI_SIGNING_PRIVATE_KEY` (the contents of the key file) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
- Anyone with write access to the repo can reach those secrets (for example with a workflow that prints them). Jayden accepted this on 11 Dec 2026, so only give write access to people he trusts.
- Do not run the command again with `--force` unless you accept that everyone must reinstall by hand.

Until the public key file exists, builds work but have no update ability, and the app skips update checks.

## Releasing

GitHub Actions builds, signs and publishes the app. The workflow is `.github/workflows/desktop-release.yml` ("Desktop release").

1. **Bump the version.** On `experimental`, run `npm run app:version -- 0.2.1`. It must be plain `X.Y.Z`. Commit and push.
2. **Beta.** Every push to `experimental` that touches app code (screens, `core`, `shared`, `desktop`, the desktop scripts or the package files) publishes a beta called `X.Y.Z-beta.<run number>` to the experimental server (pm-terminal-preview). Betas stop once `X.Y.Z` is stable, because they would never be offered.
3. **Stable.** Merging to `main` publishes `X.Y.Z` to both servers, but only once. Later pushes to `main` skip with a notice until you bump the version again.
4. **Manual run.** In the Actions tab, run "Desktop release" on `main` or `experimental`. You can type release notes. Otherwise the notes are the latest commit message.

A push builds a universal Mac app and a Windows installer, signs the update files, uploads them to the `pm-desktop` bucket and records them in `desktop_releases`. The signed files are also kept as workflow artifacts for 14 days.

Things to know:

- Cost. macOS runner minutes are the expensive part (they count 10 times Linux minutes). A beta on every push adds up, so keep app changes in fewer, larger pushes when you can. Pushes that touch no app code build nothing.
- Stable goes to both servers, so beta testers get it too. Beta goes to the experimental server only.
- Testers on the experimental server need Access bypass rules for `/desktop/update/*` and `/desktop/files/*` there, or their apps cannot fetch updates.
- Installs are still unsigned by Apple and Microsoft (see Installing above).
- Beta versions such as `0.2.1-beta.4` are fine for the Windows NSIS installer (Tauri ignores the beta part in the Windows file version). They sort before `0.2.1`, so beta testers move up to the stable build when it ships.

### Manual fallback

If Actions is unavailable, anyone can build and the owner signs, as before.

1. On a Mac, run `npm run app:build`. It makes one app for both Apple Silicon and Intel, so it needs both Rust targets (if they are missing it prints the `rustup target add` command). If the update key is on that Mac, it also signs the update files and asks for the key password. Run it on a Windows PC for the Windows installer.
2. Run `npm run app:upload`. This needs the GitHub CLI (`gh`) signed in with `gh auth login`. The files go into a draft GitHub release called `desktop-v0.2.1`. It refuses if you have uncommitted changes.
3. The owner runs `npm run app:release -- --version 0.2.1 --channel beta` on his Mac. It downloads the draft, signs the update files with the local key (it asks for the password), uploads them and records the release. Use `--channel stable` for main. Add `--dry-run` to see what it would do.

Other notes:

- A version with a dash, such as `0.2.1-beta.1`, can only go to beta.
- A release with only one platform is allowed, but the script warns which platform is missing.
- `npm run app:publish` is the lower level script both flows use. It takes a folder of signed files and has a `--dry-run` option.
- Linux builds are for local testing only and cannot be uploaded.

## Testing an update locally

Installed builds only accept updates over https, so the full install and restart test has to wait for the Cloudflare server. Until then you can test each half locally.

1. Run `npm run app:keys` (skip if already done), then build. `npm run app:build` makes signed update files when the key is on this Mac. If it did not, sign the file by hand with `node node_modules/@tauri-apps/cli/tauri.js signer sign -f ~/.claudia-securities/updater.key <the .app.tar.gz>`. Make the .app.tar.gz with `tar -czf` from the .app in `bundle/macos`.
2. Run `npm run app:publish:local -- --channel beta --notes "Test update"`. This puts the file and signature into the local dev server's storage, in `.wrangler/state`.
3. Run `npm run dev` and open `http://localhost:5173/desktop/update/darwin/aarch64/0.0.1?channel=beta`. It should show the new version. A version equal to or newer than the release gives an empty 204 answer.
4. To see the app find it, lower the version in `desktop/src-tauri/tauri.conf.json`, run `npm run app:dev`, set the channel to Beta in Settings and choose Check for updates. Development runs allow plain http with a warning. Put the version back afterwards.
