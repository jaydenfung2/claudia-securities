# 01 Architecture

Draft v0.1, 10 Dec 2026

**Update, 11 Dec 2026 (doc 12).** The app is now the platform. The screens are bundled in the desktop app and read a synced copy of the fund's data kept on the device. The app's native layer fetches outside data (market data and SEC filings) itself, using each person's own Twelve Data key. The Worker keeps only shared fund data and writes, so it no longer holds provider keys, a price cache or an R2 market cache. The browser website is retired. Where the diagram and tables below show the Worker fetching outside data, the Workers Cache API or the `MARKET_CACHE` bucket, read them as the device doing that work.

## The four layers

```
Browser                         Cloudflare                          Outside
+---------------------------+   +-----------------------------+    +-------------------+
| Shell                     |   | Cloudflare Access (login)   |    | Price provider    |
|  command bar, router,     |-->|                             |    | FX rates          |
|  window layout            |   | Worker /api/* (Hono)        |--->| News feeds        |
| Feature pages             |   |  auth check, router,        |    | Macro (e.g. FRED) |
|  one per command          |   |  feature APIs, price cache  |    +-------------------+
| Shared price store        |   |                             |
+---------------------------+   | D1  R2  KV                  |    GitHub Actions
                                +-----------------------------+<---  Python models
```

1. **Shell** (browser). The command bar, the command parser, the window manager and the router. It knows nothing about finance. It finds features through their manifests (see 02).
2. **Feature pages** (browser). One folder per feature. Pages only talk to the API through the shared API client, never to outside services directly.
3. **API layer** (one Worker). One Hono router in `worker/index.ts` that mounts every feature's `api.ts`, plus the shared core routes. It checks the login, holds API keys, caches prices, enforces what each feature may read and write, and stamps every write with the user and time.
4. **Storage and outside data.** D1, R2 and KV inside Cloudflare, and free outside data sources reached only from the API layer.

Python models sit outside this request path. They run on a schedule in GitHub Actions and write results into D1 (see Python models below).

## Cloudflare services and what each holds

| Service | Holds | Why this one |
|---|---|---|
| Workers static assets | Static shell and feature bundles | Static asset requests are free and do not count towards the Workers request limit |
| Worker | `/api/*` | Same deploy as the static assets, runs first only for `/api/*` |
| Access | Personal login in front of everything | Free for small teams, no passwords in our database |
| D1 | Positions, trades, users, securities, NAV history, log book, tasks, audit log, model results | SQL, automatic point-in-time restore |
| R2 | Research PDFs, exports, weekly D1 backups | File storage |
| KV | User settings | Few writes, many reads |
| D1 `user_layouts` | Saved window layouts and the autosaved current layout (doc 11) | Autosave would use up the KV daily write allowance |
| Workers Cache API | Latest prices | Free and does not use the KV daily write allowance |
| Cron Triggers | Price snapshot at UK close | Built into Workers |

## How a request flows

1. The person types a command, say `BOOK`, in the command bar. The shell finds that feature's manifest and opens `/book` in a window.
2. The page asks the shared API client for `/api/portfolio/positions`.
3. Cloudflare Access has already checked the login and adds a signed identity to the request.
4. The API router verifies that identity, looks the person up in the `users` table and checks their role.
5. The route reads D1 and returns JSON. Prices come from the shared price store, not from a separate fetch.
6. For writes, the route checks the record version (first save wins), writes the change and an audit row in one batch, and returns the new version.

## Free plan limits that shape the design

These figures must be checked against Cloudflare's current pricing pages before the build starts, because they change.

| Limit | Figure we are designing to | Design response |
|---|---|---|
| Workers requests | 100,000 a day | One shared price batch a minute, polling pauses when the tab is hidden, a usage counter in the status bar |
| Workers CPU time | 10 ms per request | No heavy maths on Cloudflare. Models run in GitHub Actions or in the browser |
| D1 size | 500 MB per database, 5 GB per account | No tick data in D1. Daily closes and snapshots only |
| D1 restore window | 7 days on the free plan | Weekly export to R2 for a longer record |
| KV writes | 1,000 a day | KV only for settings, never prices or layouts |
| GitHub Actions | 2,000 minutes a month on a private repo | One nightly model run |

## Where code lives

```
pm-terminal/
  shell/            command bar, parser, router, window layout
  core/             shared tables, /api/portfolio, /api/trades, /api/market
  features/
    analytics/      one folder per analytics feature
    operations/     one folder per operations feature
    reference/      one folder per reference feature
  shared/           UI kit, theme config (colours), API client, schemas, DESIGN.md
  worker/           the Worker: login check, roles, audit helpers, router that mounts every feature's api.ts
  models/           Python factor models
  migrations/       generated from core and feature migrations
  wrangler.jsonc    Cloudflare settings
  CODEOWNERS
  .github/workflows/
```

Inside one feature, for example `features/reference/pmdesk/`, the layout is always the same.

```
manifest.ts     command, ticker rule, sub-pages, routes, tables it reads and writes
pages/          one file per sub-page
api.ts          /api/pmdesk/*
migrations/     pmdesk_ tables
README.md       what it does and who owns it
```

## Suggested stack

| Part | Choice |
|---|---|
| Language | TypeScript throughout, Python for models |
| Build | Vite |
| UI | React |
| Tiling windows | Dockview or FlexLayout (to pick during step 1) |
| Tables | TanStack Table |
| Charts | TradingView Lightweight Charts |
| Browser state | Zustand |
| Validation | Zod schemas shared by browser and API |
| API routing | Hono on Cloudflare Workers |
| Local Cloudflare | Wrangler |

## Python models

Factor models run in a scheduled GitHub Actions job after UK close. The job reads positions and prices from D1 through the Cloudflare API, fits the models with numpy, pandas and statsmodels, and writes exposures and risk figures to `model_` tables, which any feature can read through the API. Quick what-ifs on screen can use Pyodide in the browser later. See 08.

## Environments

| Environment | Database | Who sees it |
|---|---|---|
| Production | `pm-prod` | Everyone with a login |
| Preview (one per pull request) | `pm-preview`, refreshed nightly from a copy of production | Everyone with a login |
| Local | Local D1 copy made from the nightly preview copy | The developer |

Previews and local work never write to production. Because the preview copy contains real holdings, it sits behind the same Access login.
