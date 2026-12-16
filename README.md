# PM Terminal

A command-driven portfolio management terminal on Cloudflare Workers (static assets + Hono API, D1, Cloudflare Access). Design docs are in `docs/`.

## Run locally

1. `npm install`
2. `cp .dev.vars.example .dev.vars` (local sign-in as the seeded admin, Access switched off on localhost only)
3. `npm run db:migrate:local && npm run db:seed:local`
4. `npm run dev` and open the URL Vite prints. Type `HELP`.

### Prices (Twelve Data)

Optional. Without a key the terminal runs on typed-in closes only. With one:

1. Sign up at twelvedata.com (free Basic plan), then copy the key from the account's API keys page.
2. For `npm run dev` in a browser, add `TWELVE_DATA_API_KEY=<key>` to `.dev.vars` (used only by the Vite dev proxy) and restart. Never commit it. In the desktop app each person saves their own key in Settings. The server does not use a key.

The free plan prices US listings and FX only (8 credits a minute, 800 a day). London listings are stored in pence (currency `GBX`) and priced from closes typed in with `SEC <SYMBOL> PRICE`. See `docs/05-market-data-and-request-budget.md`.

## Desktop app

A Mac and Windows app (Tauri) that opens this terminal in its own window and updates itself. See `desktop/README.md` and `docs/10-desktop-app.md`.

## Checks

`npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.

## Layout

| Folder | Holds |
|---|---|
| `shell/` | Command bar, parser and registry (`shell/commands`), windows, built-in pages |
| `shared/` | Theme config (`shared/theme/themes.ts`, the only place colours live), UI kit, API client, formatters, manifest types |
| `features/<group>/<command>/` | One folder per feature (`PORT`, `SEC`, `TRADE`, `USERS`, `POLY`, `HEDGE`, `COMP`, `OPTS`, `NEWS`, `MACRO`). See `docs/06-feature-contract.md` |
| `worker/` | Cloudflare Worker: Access login, roles, audit helpers, API routes |
| `core/` | Core migrations and local seed data |
| `scripts/` | Build helpers (migration gathering, desktop app build, keys and local publish) |
| `desktop/` | Tauri desktop app and its bundled connect page |

## Deploying

Needs the Cloudflare account, Access app and D1 databases from `docs/04-login-and-audit.md`. Then fill the placeholders in `wrangler.jsonc`, run `npm run db:migrate:prod` and `npm run deploy`.
