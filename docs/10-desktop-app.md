# 10 Desktop app

Draft v0.2, 10 Dec 2026. First build done on branch claude/project-thread-h44e64

**Update, 11 Dec 2026 (doc 12).** Option B (bundled screens) is now the plan. The screens are packed in the app and open instantly, even offline, and the native layer makes every outside network call with each person's own Twelve Data key (kept in the keychain, so the "app never holds a provider key" rule no longer applies). The server only holds shared fund data and writes. The browser website is retired and shows a notice to install the latest app, except in local development.

The terminal becomes an installable app for Mac and Windows. The Cloudflare Worker with D1 stays the one shared server that holds the portfolio data. Both platforms are first-class from the first release, built from the same code and updated by the same system.

This doc plans the move. No code changes until Jayden has made the decisions at the end.

## What stays the same

- The Cloudflare Worker, Hono API, D1, R2 and KV. Every app talks to the same server, so everyone sees the same positions and trades.
- Cloudflare Access for login, with the roles view, trade and admin from 04.
- Every write stamped with the signed-in person and written to the audit log on the server.
- Twelve Data and any other provider keys live only in Cloudflare secrets. The app never holds a provider key, so a copied or decompiled app gives nobody access to data or paid services.
- The React shell, Dockview windows, command bar and feature folders. The app is a new way to open them, not a rewrite.

## Tauri or Electron

Both build a Mac and a Windows app from one React codebase.

| | Tauri 2 | Electron |
|---|---|---|
| Download size | About 10 to 20 MB | About 100 to 150 MB |
| Memory use | Low, uses the web engine already in the OS | Higher, ships its own Chromium |
| Web engine | Safari engine (WKWebView) on Mac, Edge engine (WebView2) on Windows | The same Chromium on both |
| Auto-update | Built-in updater plugin with its own signed update files | electron-updater, mature and widely used |
| Native code | Rust, only needed for the thin native layer | Node.js |
| Signing and notarising in scripts | Supported by the official tauri-action | Supported by electron-builder |

Electron's main advantage is that the same Chromium renders on both platforms, so there is one engine to test. Tauri's is a much smaller, lighter app with an updater that is signed end to end and built in. The terminal uses plain React, CSS and canvas charts, which both engines handle well, so the engine difference means one extra check on each platform rather than a real risk.

**Recommendation.** Tauri 2. It fits a small team, keeps installs and updates small, and the Rust part stays a thin layer we rarely touch. If a Safari engine quirk on Mac ever blocks a feature we can switch to Electron without changing the React code, because the native layer is small.

## Where the screens come from

This is the biggest choice in the plan, because it decides how updates and old versions work.

### Option A, hosted screens (recommended to start)

The app is a native window that opens the terminal's own address on Cloudflare. The screens and the API ship together in each Cloudflare deploy.

- A merge to `main` updates every app the next time it loads, with no new app release.
- The screens and the API always match, so an old app can never call an API it does not understand.
- Login works exactly as in the browser, inside the app window.
- The native app itself changes rarely, only when we add a native feature, so app releases are few.
- The app needs the server to start. Offline use is limited to what is cached (see Offline below).

### Option B, bundled screens

The screens are packed inside the app and talk to the API over the internet.

- The app starts instantly, even offline, with the last data it saw.
- Every screen change needs a new app release on both platforms.
- Old app versions and a newer API must work together, so the API needs strict versioning.
- Login must run in the system browser and pass a token back to the app (see Login below).

**Recommendation.** Start with Option A. It gives a real Mac and Windows app with native features and a working update system for very little extra work, and it removes the old-version problem completely. Option B stays possible later for the same code, if offline start becomes important.

## Native features worth having

These are what the app gives over a browser tab. None are needed on day one.

| Feature | Use |
|---|---|
| Pop-out windows | Drag a Dockview panel out into its own OS window, for example a blotter on a second screen |
| Notifications | Price alerts, fills booked by someone else, task reminders |
| Menu bar or system tray icon | Quick look at fund value and day change |
| Global shortcut | One key combination brings the app forward with the command bar focused |
| Save dialogs | Exports saved straight to a chosen folder |
| Start at login | Opens with the saved layout each morning |

## Login from the app

Login stays with Cloudflare Access. The choice is how the app gets past it.

### Option A login, inside the app window

The app window opens the terminal's address, Access shows its login page, and the person signs in. Access sets its login cookie in the app window, just as in a browser.

- Access's one-time email code works inside the app window on both platforms.
- Google sign-in does not reliably work in embedded app windows, because Google blocks sign-in from embedded web views. If we want Google sign-in, the app opens the system browser for that step instead. The one-time email code is the simple default.

### Option B login, system browser

Cloudflare Access now supports a standard OAuth login with PKCE for native apps.

1. The app opens the system browser at the Access login page.
2. The person signs in as usual, including Google.
3. Access sends a one-time code back to a small listener on the person's own computer.
4. The app swaps the code for a short-lived access token (15 minutes by default) and a refresh token.
5. The app sends the token as `Authorization: Bearer` on every API call and keeps the refresh token in the Mac Keychain or Windows Credential Manager.

### Why not service tokens

Access service tokens are fixed keys for machines, not people. Putting one inside the app would let anyone with a copy of the app reach the data, and every write would look like the same user. They stay reserved for GitHub Actions and the Python models.

## The update system

### How an app finds and installs an update

1. On start and every few hours, the app asks the server whether a newer version exists for its platform and chip.
2. The server answers "no update", or with the new version, release notes, a download link and a signature.
3. The app checks the signature against a public key built into the app. A file that fails the check is never installed.
4. The person sees "Update ready, restart now or later". On Windows the installer runs with a small progress window.

The update signing key is separate from Apple and Microsoft code signing. Its private half lives in GitHub repo secrets, on Jayden's Mac and in a password manager. Losing it means existing installs can never update again, so it needs a second backup.

### Where updates are hosted

The GitHub repo is private, so GitHub Release downloads are not public and the app cannot fetch them without a GitHub login. Updates are hosted on Cloudflare instead.

- Installers and update files go in an R2 bucket, `pm-desktop`.
- The Worker serves `/desktop/update/{platform}/{arch}/{current_version}`, which answers "no update" or returns the newest release for that platform.
- The Worker also serves `/desktop/download`, a page with the Mac and Windows installers, behind the normal Access login.
- The update route is the one path that Access lets through without a login, because the app files contain no data, no keys and no holdings. Everything they show still comes from behind the login.
- GitHub Releases still hold a copy of each build as the record of what was shipped.

### Release channels and staged rollout

| Channel | Who | Use |
|---|---|---|
| beta | Jayden | Gets each new app build first |
| stable | Everyone | Gets it a few days later |

The channel is a setting per user in D1, so the update route can answer each person differently. Rolling back means publishing a fixed build with a higher version number.

### Forcing an update

The server keeps a `min_app_version`. An app older than that shows "Please update to continue" and offers the update instead of loading the terminal. This is only needed when the native layer changes in a way the server depends on.

## Code signing on Mac and Windows

Signing stops the operating system warning people that the app is unsafe. All sign-ups below need Jayden personally, guided step by step.

### Mac

| Item | Detail |
|---|---|
| Account | Apple Developer Program, US$99 a year (about £79), in Jayden's own name or a company's |
| Certificate | Developer ID Application, used to sign the app |
| Notarising | Apple scans each build and approves it, an App Store Connect API key would let this run automatically from a build script |
| Chips | One universal build that runs on Apple silicon and older Intel Macs |
| Without it | macOS blocks the app and the person must allow it in System Settings under Privacy and Security, on every new install. Workable for Jayden alone, poor for anyone else |

### Windows

| Option | Cost | Notes |
|---|---|---|
| Unsigned | Free | SmartScreen shows "Windows protected your PC" on first install and the person clicks More info then Run anyway. Updates still install safely because the Tauri signature is checked |
| Azure Artifact Signing (was Trusted Signing) | About US$10 a month, check current price | Individuals must be in the USA or Canada. UK organisations qualify, so this needs the fund or a company as the signer |
| OV certificate from a certificate authority | Roughly £150 to £400 a year | Open to UK individuals. The key must sit in a cloud signing service or hardware token, so pick one that works from a build script |

**Recommendation (updated 10 Dec).** The app is for a small team of friends, so ship both platforms unsigned and pay nothing. Each person allows the app once on first install, using the short guide on the download page. Updates still install safely because every update file is checked against the free Tauri update signature. Paid signing only becomes worthwhile if the app is ever given to people outside the group.

### Free install guide for the download page

- **Mac.** Open the app once and dismiss the warning. Then go to System Settings, Privacy and Security, scroll down and click Open Anyway. Tauri ad-hoc signs the app for free, which Apple silicon Macs require.
- **Windows.** When SmartScreen shows "Windows protected your PC", click More info, then Run anyway. Some antivirus tools may also ask once.
- **Updates.** The app downloads its own updates, so the warning should not come back after each update. This must be confirmed on both platforms in step 3.

## The app and the server agreeing

Under Option A the screens and API deploy together, so the only gap is a window left open across a deploy.

- Every deploy has a build number. The API returns it in a header.
- When the open screens see a newer build number they show "New version available, reload". Unsaved forms are kept.
- The native layer sends its own version in `X-App-Version` on every request, so the server can apply `min_app_version` and so the usage counter can tell browser and app traffic apart.
- Anything the screens ask of the native layer (notifications, pop-out windows) goes through one small bridge with its own version number. The screens check what the bridge supports and hide a feature it lacks, rather than failing.

If we later move to Option B, the API also needs versioned routes (`/api/v1/...`), a rule that a route only gains fields and never loses or renames them, and support for every app version newer than `min_app_version`.

## Offline and slow connections

The fund data lives on the server, and two people must never book against stale positions. So offline means read-only.

- With hosted screens the app needs the server to open. If it cannot reach the server it shows the connect page with a Retry button.
- Once open, each window keeps the last data it loaded if the connection drops, with the time it was fetched. Keeping data across a restart would need bundled screens (Option B).
- Offline, the app shows that data in grey with "Offline, data from 14:32" in the status bar.
- Trades, log entries and every other write are switched off while offline. Nothing is queued to send later, because a queued trade could clash with someone else's and would arrive with the wrong time.
- When the connection returns the app refreshes everything before allowing writes.
- Cached fund data on the device is cleared on sign out.

## Security rules for the app

- The app only loads the terminal's own address. Any other link opens in the system browser.
- Only that address may call the native bridge, and the bridge only exposes the features listed above. No general file system or shell access.
- The app contains no API keys, provider keys or service tokens. The only key inside it is the public half of the update key.
- A strict Content Security Policy, as in the browser.

## Release workflow

Desktop releases are separate from web deploys. Web changes keep shipping on every merge to `main` as in 09.

GitHub Actions builds, signs and publishes the app (`.github/workflows/desktop-release.yml`). The signing key is stored in repo secrets, so trusted collaborators can push to `main` and `experimental` and the release happens without Jayden's Mac.

1. Raise the version with `npm run app:version -- 0.2.1` on `experimental` (plain `X.Y.Z`), then commit and push.
2. Every push to `experimental` that touches app code publishes a beta, `0.2.1-beta.<run number>`, to the experimental server. Betas stop once `0.2.1` is stable.
3. Merging to `main` publishes `0.2.1` as stable to both servers, once. Later pushes to `main` skip until the version is bumped.
4. A release builds a universal Mac app and a Windows installer, signs the update files, uploads them to the `pm-desktop` R2 bucket and records them in `desktop_releases`. There is no Apple or Microsoft signing.
5. Cost. macOS runner minutes are the expensive part, so the workflow only runs when app code changes.
6. Fallback. `npm run app:upload` and `npm run app:release` still work: anyone builds, and Jayden signs and releases from his Mac.

### Update key

Jayden creates the update key on Jayden's own Mac with `npm run app:keys`. Claude never sees it. The command saves it in `~/.claudia-securities/` and writes the public half to `desktop/updater-pubkey.txt` for committing. Jayden then copies the key and its password into GitHub repo secrets. Back up the key and password in a password manager as well.

| Secret | Where |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | GitHub repo secrets, used only by the build job. Anyone with write access to the repo could reach them, which Jayden accepted on 11 Dec 2026. A copy also stays on Jayden's Mac and in a password manager |
| `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` | GitHub repo secrets, used by the plan and publish jobs (and by the web deploy) |
| Cloudflare sign-in for `wrangler` | Jayden's Mac, for the manual fallback |

## Where the code goes

```
desktop/
  src-tauri/        Rust native layer, Tauri config, icons, capabilities, updater
  ui/               bundled connect page (server address, channel, can't reach server)
scripts/desktop/    app:build, app:upload, app:release, app:version, app:keys, app:publish:local, release-plan (used by Actions)
worker/desktop.ts   update route and update files, outside the login
shared/desktop/     app detection and version comparison
shell/version/      new version banner and too-old app block
```

The remote page gets no access to the computer. The app tells it only its version and platform, through `window.__CLAUDIA_APP__`, and the shell sends these as `X-App-Version` and `X-App-Platform`.

When Cloudflare is set up, Access needs a bypass policy for `/desktop/update/*` and `/desktop/files/*` only, so installed apps can fetch updates without signing in. The download page stays behind the login (doc 04, setup step 7).

## Steps

| Step | What | Status |
|---|---|---|
| 0 | Cloudflare account, Access, production deploy (already planned in 09) | Not started, needs Jayden's sign-ups |
| 1 | Build number, `X-App-Version`, new version banner, too-old app block, offline read-only mode | Built 10 Dec |
| 2 | Tauri app that opens the local dev server, with server settings and the connect page | Built 10 Dec, needs a first run on Mac and Windows |
| 3 | Update route, update files from R2, beta and stable channels, `app:keys`, local publish | Built 10 Dec, full install test waits for https on Cloudflare |
| 4 | GitHub Actions builds, signs and publishes (beta from `experimental`, stable from `main`); manual upload and release kept as fallback | Built 11 Dec, first run waits for the repo secrets |
| 5 | Install guide for unsigned Mac and Windows installs | In `desktop/README.md`, download page later |
| 6 | Paid signing, only if the app goes beyond the group | Not planned |
| 7 | Native features (pop-out windows, notifications, tray, shortcut) one at a time, each as a feature brief | Later, Jayden picks the order |
| 8 | Optional bundled screens with system browser login, which would also allow opening offline | Only if offline start is wanted |

## Decisions made on 10 Dec 2026

1. Tauri 2, not Electron.
2. Hosted screens. Until Cloudflare exists the app points at the local dev server, `http://localhost:5173`, and the address is a setting.
3. Unsigned on Mac and Windows, with the one-time Open Anyway or Run anyway step.
4. GitHub builds and signs, with the key in repo secrets (decided 11 Dec evening, after an earlier same-day local-only plan). The manual local flow stays as a fallback.
5. App name Claudia Securities, identifier `com.jaydenfung.claudiasecurities`.
6. The update key is created by Jayden on Jayden's own computer with `npm run app:keys`.
7. First version is the window, updater, version checks and offline read-only. Native extras come later.
8. Booking trades or any other write offline is never allowed.
9. No installable web app for now.

## Still open

- Login method inside the app once Access is on. Recommended the one-time email code, because Google blocks sign-in inside embedded windows.
- Windows testing, which Jayden will do later.

## Sources checked on 10 Dec 2026

- Tauri updater plugin, https://v2.tauri.app/plugin/updater/
- Tauri capabilities and remote access, https://v2.tauri.app/security/capabilities/
- Cloudflare Access for native apps and agents, https://developers.cloudflare.com/cloudflare-one/access-controls/authenticate-agents/
- Azure Artifact Signing pricing, https://azure.microsoft.com/en-gb/pricing/details/artifact-signing/
