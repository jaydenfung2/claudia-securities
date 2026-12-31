# Architecture, data, and auth

## Why app-first

Calling the Worker for every screen read hit roughly 0.8 s per round trip from Singapore plus 0.2 to 0.25 s per query to D1 in Western Europe. Moving reads, the ticker directory, market data, and SEC EDGAR parsing onto each device removes that latency, eliminates the weekly D1 directory import writes, and avoids the 10 ms Worker CPU limit on large filers.

The deployed browser website is retired and renders `shell/RetiredNotice.tsx`. Local browser development (`npm run dev`) remains supported through Vite's `/ext/<source>` proxy. The Worker uses Cloudflare Smart Placement (`wrangler.jsonc`) to run near D1 and caches user rows for 60 s per isolate (`worker/auth/middleware.ts`).

## Request and sync flow

`shared/api/client.ts` validates that all requests use relative `/api/*` paths.

1. On `GET`, `tryLocal()` checks `shared/local/router.ts` first.
2. `shared/local/routes.ts` answers shared-data reads from IndexedDB for `/api/portfolio`, `/api/portfolio/:id/positions`, `/api/portfolio/:id/trades`, `/api/securities`, `/api/securities/search`, `/api/securities/resolve/:symbol`, `/api/listings/resolve/:symbol`, `/api/listings/:listingId`, `/api/directory/search`, and `/api/users`. If a local handler throws a non-`ApiError` failure, the client falls back to the server.
3. `shared/devicedata/` (`marketRoutes`, `fundamentalsRoutes`) answers `/api/market/quotes`, `/api/market/history/:listingId`, `/api/market/logo/:listingId`, `/api/market/prices/:securityId`, `/api/fundamentals/:listingId`, and `/api/fundamentals/:listingId/filings` using IndexedDB blobs plus `getPlatform().external(source, path)`.
4. `shared/local/sync.ts` pulls shared-data deltas through `GET /api/sync?since=<audit_id>`, returning changed rows plus positions for any security whose trades changed. Sync runs at app start, once a day while open, on reconnect, right after writes (except `/api/layouts`), and at most every 15 s when a shared-data screen opens. On sign-out, `wipeFundData()` clears fund tables while keeping the public ticker directory and outside-data blobs.
5. Writes (`POST`, `PUT`, `PATCH`, `DELETE`) go straight to the Worker online via `getPlatform().server(...)`. Offline writes throw `ApiError` immediately and are never queued.

## External sources and market data

Screens never call outside hosts directly. In the desktop app, `desktop/src-tauri/src/native.rs` performs the HTTP request; in browser dev, `vite.config.ts` proxies `/ext/<source>`. `scripts/verify-parity.mjs` enforces 4-way parity across `native.rs`, `vite.config.ts`, `shared/platform/index.ts`, and `shared/devicedata/platformFetch.ts`.

| Source key | Base host | Purpose and auth notes |
| --- | --- | --- |
| `sec-data` | `https://data.sec.gov` | SEC EDGAR JSON APIs. Adds `User-Agent: Claudia Securities <email>`. |
| `sec-www` | `https://www.sec.gov` | `company_tickers.json` and filing indexes. Adds SEC `User-Agent`. |
| `twelvedata` | `https://api.twelvedata.com` | Quotes, daily history, FX, logos. Injects user's `apikey` from keychain or `.dev.vars`. |
| `nasdaqtrader` | `https://www.nasdaqtrader.com` | Public US ticker directory symbol files. |
| `polymarket-gamma` | `https://gamma-api.polymarket.com` | Polymarket events and markets metadata. |
| `polymarket-clob` | `https://clob.polymarket.com` | Polymarket orderbook. |
| `polymarket-data` | `https://data-api.polymarket.com` | Polymarket v2 price history. |
| `cboe` | `https://cdn-api.cboe.com` | Cboe delayed quotes and options chains. |
| `nasdaq-api` | `https://api.nasdaq.com` | Nasdaq delayed US equity and ETF options chains and earnings calendar. |
| `google-news` | `https://news.google.com` | Google News RSS feed. |
| `treasury` | `https://home.treasury.gov` | US Treasury daily yield curve rates. |
| `fiscaldata` | `https://api.fiscaldata.treasury.gov` | US Treasury Fiscal Data JSON API. |
| `fred` | `https://api.stlouisfed.org` | FRED macro series. Optional user `api_key` from keychain or `.dev.vars`. |
| `yahoo` | `https://query2.finance.yahoo.com` | Yahoo Finance `quoteSummary` (including `assetProfile` sector/industry), chart history, and fallback data. Native and dev manage cookie and crumb. |
| `ecb` | `https://data-api.ecb.europa.eu` | ECB Euro Area sovereign yield curve and Deposit Facility policy rate CSV. |
| `boe` | `https://www.bankofengland.co.uk` | Bank of England Bank Rate and UK Gilt yield CSV (IADB). |
| `mof-jp` | `https://www.mof.go.jp` | Japan Ministry of Finance JGB daily yield curve CSV. |
| `boc` | `https://www.bankofcanada.ca` | Bank of Canada Valet benchmark yields and policy rate JSON. |

Key rules for external data and market state:

- `native.rs` restricts external redirects to the same host over HTTPS, maximum 3 hops.
- SEC fair-access requires the signed-in user's email through `setContactEmail(email)` before SEC requests run.
- Twelve Data Basic free tier allows 8 credits a minute and 800 a day for US listings and FX only.
- `shared/market/priceStore.ts` batches quote requests across open windows into one shared store.
- London (`XLON`) securities store prices in pence (`GBX`, equal to `0.01 GBP`) and use manual daily closes via `GET` and `PUT /api/market/prices/:securityId/:date` in D1.
- `shared/local/directory.ts` builds the US ticker directory weekly on-device from Nasdaq Trader and SEC files. Browsing a directory ticker never writes to D1. It becomes a `securities` row only when promoted (`POST /api/securities/promote`).

## Auth, roles, and audit

Cloudflare Access (one-time email PIN) sits in front of production and preview Workers. `worker/auth/access.ts` verifies `Cf-Access-Jwt-Assertion` with `jose` and returns 503 if `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is unconfigured. `worker/auth/middleware.ts` then checks that the email exists and is active in D1 `users`. `AUTH_MODE=dev` is accepted only on localhost through `.dev.vars`.

Access uses a two-list gate. A person must appear on both the Cloudflare Access allow list and the D1 `users` table. Admins can optionally sync the Access allow list through `core/api/cloudflareAccess.ts` when `CF_ACCESS_*` secrets are configured.

| Role | Allowed actions |
| --- | --- |
| `view` | Read all pages and manage own layouts (`/api/layouts/*`). |
| `research` | Everything in `view`, plus non-GET writes on all mounted feature APIs (`/api/<feature>/*` enforced in `worker/index.ts`). |
| `trade` | Everything in `research`, plus promote directory tickers (`POST /api/securities/promote`), enter manual closes (`PUT /api/market/prices/:securityId/:date`), propose trades (`POST /api/portfolio/:id/trades` stored as `proposed`), and cancel trades. |
| `pm` | Everything in `trade`, plus manual sign-off (`approve` or `reject` on proposed trades, since all trades start as `proposed`), amend or cancel booked trades, edit portfolio settings (`PATCH /api/portfolio/:id`), and record corporate actions and NAV snapshots (`POST /api/corp/actions`, `PUT /api/corp/nav`). |
| `admin` | Everything in `pm`, plus create portfolios (`POST /api/portfolio`), manually create or edit securities (`POST` and `PATCH /api/securities`), delete corporate actions (`DELETE /api/corp/actions/:id`), and manage users and Access sync (`/api/users/*`). Admins cannot demote or deactivate themselves or leave zero active admins. |

Every mutating API call adds an `audit_log` row inside the same D1 batch (`worker/db/audit.ts`) with server-derived `user_id`, `before` and `after` JSON, and the `Cf-Ray` `request_id`. The client never supplies `created_by`. `audit_log` is append-only.

`shared/platform/index.ts` sends `redirect: "manual"` on server calls so an expired Access session returns an opaque redirect mapped to status 401 instead of a network error. That triggers `shell/auth/SessionEnded.tsx` without discarding unsaved form input.

## Data model, migrations, and free-tier constraints

Core data principles:

- One internal `security_id` per security. Provider symbols live in `security_aliases`.
- Trades are the source of truth. Booking, approving, amending, or cancelling a trade rebuilds `positions` atomically, including linked foreign cash legs.
- Nothing is hard-deleted. Records are cancelled, superseded, rejected, or deactivated.
- Timestamps are UTC ISO 8601 text. Booked quantities and prices are decimal strings (no floating point).
- Editable rows carry `version INTEGER NOT NULL DEFAULT 1`. Updates run `WHERE id = ? AND version = ?` and return 409 when zero rows change so the UI keeps the user's unsaved input.

Active core tables from `core/migrations/0001..0010`:

- Identity and audit: `users`, `audit_log`.
- Reference and book: `portfolios` (with `starting_capital`, `inception_date`, `benchmark_symbol`), `securities`, `securities_fts`, `security_aliases`, `trades` (statuses `proposed`, `booked`, `rejected`, `cancelled`, `amended`, plus FX, sizing, and approval columns), `positions`, `corporate_actions`.
- Pricing and NAV: `prices_daily` (manual closes), `fx_daily`, `nav_history`.
- App state: `user_layouts` (per-user named layouts and `_current` autosave), `user_bookmarks` (per-user `GO` bookmarks and personal aliases), `desktop_releases`.
- Retired by `0008_retire_server_market_data.sql`: `security_directory`, `security_directory_fts`, `provider_usage`.
- Read-only core audit query: `GET /api/audit` returns filtered `audit_log` rows joined with user initials.

Feature-owned tables use `<command>_*` prefixes and live in `features/<group>/<cmd>/migrations/`. `npm run db:gather` runs `scripts/gather-migrations.mjs`, copying core and feature SQL into git-ignored `migrations/` using `LOCKED_KEYS` for deterministic ordering on fresh checkouts. Append new migration keys to `LOCKED_KEYS`, never reorder existing entries, and only add columns in a single release (dropping or renaming requires two releases).

Free-tier limits shape the design. Workers allow 10 ms CPU and 100k requests a day, so heavy math runs in the browser or out-of-band. D1 targets daily closes rather than ticks to stay under 500 MB. KV's 1,000 writes a day cap is why layouts live in D1 `user_layouts`.
