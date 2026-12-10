# PM Terminal

A command-driven portfolio management terminal on Cloudflare Workers (static assets + Hono API, D1, Cloudflare Access). Design docs are in `docs/`.

## Run locally

1. `npm install`
2. `cp .dev.vars.example .dev.vars` (local sign-in as the seeded admin, Access switched off on localhost only)
3. `npm run db:migrate:local && npm run db:seed:local`
4. `npm run dev` and open the URL Vite prints. Type `HELP`.

## Checks

`npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.

## Layout

| Folder | Holds |
|---|---|
| `shell/` | Command bar, parser and registry (`shell/commands`), windows, built-in pages |
| `shared/` | Theme config (`shared/theme/themes.ts`, the only place colours live), UI kit, API client, formatters, manifest types |
| `features/<group>/<command>/` | One folder per feature (none yet). See `docs/06-feature-contract.md` |
| `worker/` | Cloudflare Worker: Access login, roles, audit helpers, API routes |
| `core/` | Core migrations and local seed data |
| `scripts/` | Build helpers (migration gathering) |

## Deploying

Needs the Cloudflare account, Access app and D1 databases from `docs/04-login-and-audit.md`. Then fill the placeholders in `wrangler.jsonc`, run `npm run db:migrate:prod` and `npm run deploy`.
