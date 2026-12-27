# PM Terminal

A command-driven, Bloomberg-style portfolio management terminal built as a Tauri 2 desktop app with bundled React screens, a synced IndexedDB cache, and a Cloudflare Worker + D1 backend for shared fund data and writes.

## Run locally

1. Run `npm install`.
2. Run `npm run local:start` (creates `.dev.vars` if missing, applies local D1 migrations, seeds demo data on an empty database, and starts Vite on `http://localhost:5173`).
3. Open the URL Vite prints and type `HELP`.

Other local helpers are `npm run local:desktop` (starts the server and launches Tauri dev in one terminal) and `npm run local:reset` (wipes `.wrangler/state`, reapplies migrations, and re-seeds demo data).

## Development and release flow

- Branch `feat/*` or `fix/*`, merge to `experimental`, and test locally with `npm run local:start` or `npm run local:desktop` (zero GitHub Actions runs). The hosted `pm-terminal-preview` Worker is kept dormant and unused.
- Merge `experimental` into `main` to automatically deploy the production Cloudflare Worker (`deploy.yml`).
- Batch desktop releases and either build locally (`npm run app:build`) or bump with `npm run app:version -- X.Y.Z` and run `npm run app:tag -- --push` on `main` to trigger `.github/workflows/desktop-release.yml` via a `vX.Y.Z` tag.

## Optional dev keys

Add these to `.dev.vars` for local browser development (never commit `.dev.vars`). In the desktop app, each user saves keys in Settings (stored in the OS keychain).

- `TWELVE_DATA_API_KEY` enables US equity and FX quotes, history, and logos (free Basic plan allows 8 credits a minute and 800 a day). Without it, the terminal uses manual closes only. London (`XLON`) holdings are stored in pence (`GBX`) and priced manually with `SEC <SYMBOL> PRICE`.
- `FRED_API_KEY` enables optional FRED inflation and credit series in `MACRO`.
- `DEV_USER_EMAIL` sets the local seeded user and the SEC EDGAR contact email.

## Verification and desktop builds

- Full pre-push check (static, parity, unit, Rust, live sources, and Playwright E2E): `npm run verify:prepush -- --e2e`
- Desktop dev mode (with `npm run dev` running): `npm run app:dev`
- Local desktop installer build: `npm run app:build`

## Layout

| Path | Holds |
| --- | --- |
| `shell/` | Command bar, parser, manifest registry, Dockview window manager, built-in pages |
| `shared/` | Theme tokens (`shared/theme/themes.ts`), UI kit, API client, IndexedDB sync, device-side data handlers, platform bridge |
| `features/<group>/<cmd>/` | 23 isolated features across `analytics`, `operations`, and `reference` |
| `core/` | Core D1 migrations, seed SQL, shared Worker API routes, position rebuild logic, provider parsers |
| `worker/` | Hono Worker, Cloudflare Access auth, 5-tier role middleware, audit helpers, updater routes |
| `desktop/` | Tauri 2 Rust native layer, keychain secrets, capabilities, Settings UI |
| `scripts/` | Migration gatherer, 4-layer verification scripts, desktop build and release tools |

## Documentation

- [AGENTS.md](AGENTS.md) is the agent entry point, invariants, and pre-push policy.
- [docs/architecture.md](docs/architecture.md) covers data flow, local sync, external sources, auth, roles, and the D1 schema.
- [docs/features-and-ui.md](docs/features-and-ui.md) covers commands, the feature contract, the 23-feature catalog, themes, and windows.
- [docs/desktop-and-ops.md](docs/desktop-and-ops.md) covers Tauri, the updater, local dev, Cloudflare deployment, and release workflows.
