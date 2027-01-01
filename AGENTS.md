# Claudia Securities terminal

A command-driven, Bloomberg-style portfolio management terminal for a small team. It runs as an app-first Tauri 2 desktop application with bundled React screens, a synced IndexedDB cache, and a Rust native network layer, backed by one Cloudflare Worker and D1 database for shared fund data and writes. Every feature lives in an isolated folder, the UI uses minimal black, white, and blue with zero decoration, and offline mode is read-only.

## Repository map

| Path | Responsibility |
| --- | --- |
| `shell/` | Command bar, parser, `import.meta.glob` manifest registry (`shell/commands/`), Dockview window manager and presets (`shell/windows/`), auth gate, version watcher, and built-in pages (`HELP`, `MENU`, `LAYOUT`). |
| `shared/` | Theme tokens (`shared/theme/themes.ts`), UI kit (`shared/ui/`), API client (`shared/api/client.ts`), IndexedDB local data and sync (`shared/local/`), device-side market and SEC handlers (`shared/devicedata/`), platform bridge (`shared/platform/`), decimal and formatting helpers. |
| `features/<group>/<cmd>/` | 23 isolated features across `analytics`, `operations`, and `reference`. Each holds `manifest.ts` and `pages/`, plus optional `api.ts`, `migrations/`, and `tests/`. |
| `core/` | Core D1 migrations (`core/migrations/`), seed SQL (`core/seed/`), shared Worker API routes (`core/api/` for portfolio, trades, securities, corp, prices, layouts, users, sync, and Cloudflare Access sync), position rebuild logic, and market provider parsers reused on-device. |
| `worker/` | Hono Worker entrypoint (`worker/index.ts`), Cloudflare Access JWT auth and 5-tier role middleware (`worker/auth/`), D1 audit helpers (`worker/db/audit.ts`), and desktop updater routes (`worker/desktop.ts`). |
| `desktop/` | Tauri 2 Rust native layer (`desktop/src-tauri/src/`), keychain secrets, capabilities and permissions, bundled Settings UI (`desktop/ui/`), and updater public key (`desktop/updater-pubkey.txt`). |
| `scripts/` | Migration gatherer (`gather-migrations.mjs`), 4-layer verification suite (`verify-parity.mjs`, `verify-static.mjs`, `verify-live-sources.mjs`, `verify-e2e.mjs`, `verify-prepush.mjs`), and desktop build, upload, and release scripts (`scripts/desktop/`). |

TypeScript path aliases defined in `tsconfig.json` are `@shared/*`, `@shell/*`, and `@features/*`.

## Non-negotiable invariants

- External network calls go through `shared/api/client.ts` or `getPlatform().external(source, path)`. Screens do not call `fetch` on outside hosts directly. Adding an external source requires 4-way parity across `desktop/src-tauri/src/native.rs`, `vite.config.ts`, `shared/platform/index.ts`, and `shared/devicedata/platformFetch.ts`, plus a contract probe in `scripts/verify-live-sources.mjs`.
- External links in React components use `openExternalUrl()` from `@shared/platform`. Do not use raw `target="_blank"` on external URLs.
- Colours come from `shared/theme/themes.ts` only. ESLint rejects colour literals outside `shared/theme/`. Charts read colours through `useThemeColours()`.
- Roles follow `view < research < trade < pm < admin`. The server derives `created_by` from the verified login, checks optimistic locking `version` (returning 409 on conflict), writes an `audit_log` row in the same D1 batch, and never deletes records (cancel, supersede, or deactivate instead). Offline writes are disabled and never queued.
- Features register through `manifest.ts` using `defineFeature`. Mount any feature `api.ts` in `worker/index.ts`, add the folder to `CODEOWNERS`, append new SQL migration keys to `LOCKED_KEYS` in `scripts/gather-migrations.mjs` without reordering existing keys, and add smoke checks (plus D1 write and delete round-trips when stateful) in `scripts/verify-e2e.mjs`. Schema migrations only add columns.
- Timestamps are stored as UTC ISO 8601 strings and displayed in UK time (`Europe/London`). Booked amounts use decimal strings or minor-unit integers rather than floats. London securities use `GBX` (pence, equal to 0.01 GBP).
- Never use fake, hardcoded, mock, or synthetic market prices, expected returns, volatilities, FX rates, or portfolio figures in production screens or APIs. Always derive values from live market or D1 sources and show `LoadingRows` or `EmptyState` when live data is unavailable.

## Reference docs

Read only the doc that matches the task.

- [docs/architecture.md](docs/architecture.md) covers data flow, IndexedDB local sync, Worker and D1 schema, external market and SEC sources, auth, roles, and audit rules. Read it before changing API routing, sync, database tables, auth, or external data providers.
- [docs/features-and-ui.md](docs/features-and-ui.md) covers command grammar, the feature contract, the 23-feature catalog, theme tokens, UI states, and the Dockview window and layout system. Read it before adding or editing features, commands, themes, shared UI, or window behavior.
- [docs/desktop-and-ops.md](docs/desktop-and-ops.md) covers the Tauri 2 native layer, keychain secrets, updater, local dev, Cloudflare Access and deployment, and release workflows. Read it before changing `desktop/`, deploy config, or release scripts.

## Pre-push verification and build policy

**Branching and version control policy.** Whenever a new feature, improvement, or bug fix is finished, automatically verify (`npm run verify:static` and relevant checks), bump the beta version with `npm run app:version -- <keyword>` on `experimental`, commit and push to `experimental`, and then (after committing so `.build-stamp.json` matches `HEAD`) run `npm run app:build:experimental -- --no-bundle` so the pinned `Claudia Securities Experimental` Taskbar app (`%LOCALAPPDATA%\Claudia Securities Experimental\claudia-securities.exe`), its `.build-stamp.json`, and the Taskbar shortcut are updated in place automatically. Only promote, bump to a stable `X.Y.Z` version, merge, and push to `main` when explicitly prompted by the user. Never push to `main` unprompted.

**Versioning scheme (`MAJOR.MINOR.PATCH` on `main`, `MAJOR.MINOR.PATCH-beta.N` on `experimental`).** Use the keyword flags in `npm run app:version -- <spec>` so version numbers stay consistent.

- **First number (`MAJOR`)**: breaking change, major architectural overhaul, or incompatible D1/desktop change (`npm run app:version -- beta:major`).
- **Second number (`MINOR`)**: new user-facing feature, new command/screen, or substantial functional enhancement (`npm run app:version -- beta:minor`).
- **Third number (`PATCH`)**: bug fix, small UI/CSS polish, docs, or internal chore (`npm run app:version -- beta:patch` or `beta`).
- **Staying in a beta cycle**: once `experimental` is on `X.Y.Z-beta.N`, every subsequent experimental update increments only `N` (`beta.1 -> beta.2 -> beta.3`) via `npm run app:version -- beta`, unless the cycle escalates in scope (for example, a patch beta `4.4.1-beta.1` gaining a new feature escalates via `beta:minor` to `4.5.0-beta.1`). Plain `X.Y.Z` is never used on `experimental`.
- **Promoting to `main`** (only when explicitly prompted by the user): run `npm run app:version -- stable` to drop `-beta.N` (`4.4.0-beta.3 -> 4.4.0`), merge `experimental` into `main`, and push `main`.

Run the local verification stack before pushing any feature, bug fix, or native desktop change to `experimental` or `main`.

1. Layer 1 (`npm run verify:static`) runs browser and worker TypeScript typechecks, ESLint (including theme-token rules), `db:gather`, `scripts/verify-parity.mjs`, Vitest, and `cargo test` when Rust is installed.
2. Layer 2 (`npm run verify:live`) calls every external source (`polymarket-gamma`, `polymarket-clob`, `nasdaq-api`, `google-news`, `treasury`, `fiscaldata`, `sec-data`, `sec-www`, and optional `fred`) using the same-host HTTPS redirect policy and headers from `native.rs`, then checks live payload invariants.
3. Layer 3 (`npm run verify:e2e`) migrates and seeds local D1, starts `vite` on a dedicated port, drives the Command Bar in headless Chromium via Playwright across features, tests `openExternalUrl` link interception, runs D1 write and delete round-trips, and asserts zero console errors, page errors, or `ErrorState` banners.
4. Run Layers 1 through 3 together with `npm run verify:prepush -- --e2e`.
5. Layer 4 (`npm run app:build`) builds the desktop app locally. Run it whenever `desktop/` changes or before cutting a release.

GitHub Actions build policy keeps CI minutes low. Pushing to `experimental` runs zero GitHub Actions workflows, and the `pm-terminal-preview` Worker is kept dormant and unused as an optional fallback. Pushing to `main` automatically runs `.github/workflows/deploy.yml` to deploy the production Cloudflare Worker only. Desktop installer builds in `.github/workflows/desktop-release.yml` never run on branch pushes, because they run only when a `vX.Y.Z` tag is pushed (`npm run app:tag -- --push`) or via manual `workflow_dispatch` with an optional `platforms` selector (`both`, `mac`, `windows`). For local-only desktop testing and builds, run `npm run local:start`, `npm run local:desktop`, `npm run app:build`, and `npm run build`.
