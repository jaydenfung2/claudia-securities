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

Avoid using GitHub Actions for building (especially macOS runners, which burn 10× minutes). Automatic desktop builds on `experimental` are disabled in `.github/workflows/desktop-release.yml` ("Desktop release").

### Experimental builds (local-first, no Actions credits)

For all `experimental` builds, build locally and push/upload directly to GitHub. Unsigned builds are fine for `experimental`.

1. **Bump the version (when cutting a new build).** On `experimental`, run `npm run app:version -- 0.2.1` (plain `X.Y.Z`), commit, and `git push`.
2. **Build locally.** Run `npm run app:build`. On Mac it builds both Apple Silicon and Intel (pass `-- --native` for current-chip testing); on Windows it builds the NSIS installer. If no update signing key is present locally, it builds unsigned and skips update files, which is fine for `experimental`.
3. **Upload to GitHub.** Run `npm run app:upload` (needs `gh auth login`). It uploads the local build to a draft GitHub release called `desktop-v0.2.1`. It refuses if you have uncommitted changes.
4. **Do not** manually trigger `.github/workflows/desktop-release.yml` (`workflow_dispatch`) on `experimental`.

### Stable releases (`main`)

1. **Stable.** Merging to `main` runs `.github/workflows/desktop-release.yml` and publishes `X.Y.Z` to both servers, but only once per version. Later pushes to `main` skip with a notice until you bump the version again.
2. **Manual fallback.** If Actions is unavailable or you want to avoid Actions credits for stable too, build locally (`npm run app:build`), run `npm run app:upload`, and the owner runs `npm run app:release -- --version 0.2.1 --channel stable` (or `--channel beta`) on his Mac to download the draft, sign with the local key, upload to `pm-desktop`, and record the release in `desktop_releases`. Add `--dry-run` to preview.

Things to know:

- Cost. macOS runner minutes count 10 times Linux minutes, so keep builds local on `experimental` and only cut stable builds from `main` when ready.
- Stable goes to both servers, so beta testers get it too. Beta goes to the experimental server only.
- Testers on the experimental server need Access bypass rules for `/desktop/update/*` and `/desktop/files/*` there, or their apps cannot fetch updates.
- Installs are still unsigned by Apple and Microsoft (see Installing above).
- Beta versions such as `0.2.1-beta.4` are fine for the Windows NSIS installer (Tauri ignores the beta part in the Windows file version). They sort before `0.2.1`, so beta testers move up to the stable build when it ships.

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
