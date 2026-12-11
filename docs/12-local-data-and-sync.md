# 12 App-first platform, local data and sync

Draft v0.3, 11 Dec 2026. Decisions made 11 Dec (below). First build on branch `claude/project-thread-a5x8c8`, PR into `experimental`.

v0.2 follows Jayden's direction of 11 Dec. The app becomes the platform. It keeps almost all data on the device and fetches outside data (SEC, market data) itself. The server only holds shared data and hands out updates.

## Why

Opening a screen is slow because nearly every screen asks the server for its data each time, and each ask is expensive from where Jayden is.

### What was measured (11 Dec, from Jayden's Mac)

Timed in the built-in browser against the live terminal, on routes that need no sign-in, 8 to 12 tries each, median shown.

| Request | What the server does | Time |
| --- | --- | --- |
| `/cdn-cgi/trace` | Nothing. Cloudflare answers before our code runs | about 0.8 s |
| `/desktop/update/...` with a bad version | Our code runs, no database | about 0.8 to 0.9 s |
| `/desktop/update/...` with a real version | Our code runs, one database query | about 1.05 s |

1. **Each round trip costs about 0.8 s before any work is done.** The connection shows as Japan, served by Cloudflare's Singapore data centre. Only fewer requests can fix this.
2. **Each database query adds about 0.2 to 0.25 s.** Our code runs in Singapore but the database lives in Western Europe, so each query crosses the world and back. Every `/api` request already does one query just to look up the signed-in user.
3. **A screen like DES sends 8 requests, and search sends one per keystroke.**
4. Cloudflare Access adds no extra round trip once signed in.

The timings were taken with the browser pane in the background, which can add a little. The pattern holds.

## The new shape

| | Today (web-based) | New (app-based) |
| --- | --- | --- |
| Screens | Loaded from the server each time the app opens | Built into the app, open instantly and offline |
| Data the screens read | Asked from the server per screen | Read from a database on the device |
| SEC fundamentals and filings | Server fetches, keeps in R2 | The app fetches straight from SEC and keeps them |
| Market data (quotes, history, logos) | Server fetches with the shared key | The app fetches straight from the provider |
| Ticker directory | Server database, searched per keystroke | Built and searched on the device |
| Shared fund data (trades, positions, users) | Server, asked per screen | Server is the owner, the device keeps a synced copy |
| Writes (book a trade, edit a user) | Server | Server, online only, unchanged |

### On the device

- **A local database** (the webview's IndexedDB, which the app keeps between restarts). It holds the directory with its own search index, the fund's securities, a copy of trades, positions, users, the portfolio, manual prices and NAV, window layouts, price history, fundamentals, filings and logos.
- **A small native layer** (the Rust side of Tauri) that makes every network call. Browsers block a web page from calling SEC or most data providers directly, but the native layer is not a browser and is not blocked. It also keeps secrets such as a provider key out of the screens.
- **The screens** are the same React code as now, packed inside the app (this is Option B in doc 10). They read and write only through the local database and the native layer.

### On the server (Cloudflare Worker and D1)

What stays.

- Users and roles, the portfolio, fund securities, trades, positions, manual prices, FX and NAV, each person's window layouts, and the audit log.
- Every write, with the role and version checks it has today.
- A new sync route (below).
- App releases and the update files.
- Cloudflare Access login.

What goes.

- All market data routes, the fundamentals routes, directory search, the market credit budget table and the R2 market cache.
- The ticker directory table and its search index. This also ends the roughly 77,000 database writes each directory import costs, which was the D1 free plan problem.

The server becomes small and cheap. Most of its work becomes small sync requests when someone opens the app or looks at shared data.

## How data moves

### Shared data, one sync request

`GET /api/sync?since=<cursor>` returns, in one answer, everything shared that changed since the device last asked.

- The cursor is the newest `audit_id` the device has seen. Every write already records the table and record it touched in `audit_log`, so the server finds changes with one indexed query and no new tables.
- Positions have no audit row of their own, so the server sends the positions of any security whose trades changed.
- When nothing changed the answer is a few bytes. On first start, or when the cursor is too old, the server sends a full copy, which is small for one fund.
- The app asks when it opens, once a day while open, when it comes back online, right after each write, and whenever a screen shows shared data such as PORT holdings or trades (at most every 15 seconds).

### Writes

Booking, amending or cancelling a trade, editing a security and managing users all go straight to the server, as now. The answer carries the new rows and cursor, so the device updates its copy without a second request. Offline stays read-only and nothing is queued, as doc 10 decided.

Promoting a directory ticker into the fund becomes "create this security" with the details the app already has from its own directory. The server checks the role and writes it.

### Outside data, fetched by the device

| Data | Source | When the device fetches |
| --- | --- | --- |
| Ticker directory | Nasdaq Trader symbol files plus SEC's ticker to CIK list (both free and public) | Once a week, in the background |
| Fundamentals and filings | SEC EDGAR, with the signed-in person's email as contact, as SEC asks | When first viewed, then at most once a day to check for a new filing |
| Daily price history | Market data provider | When first viewed, then only the days after the last bar, after each US close |
| Live quotes | Market data provider | While a screen showing them is open |
| Logos | Market data provider | Once, kept 30 days |

The parsing code that turns SEC answers into the FA and FIL tables moves from the Worker into the app unchanged. It also stops worrying about the Worker's 10 ms CPU limit on huge filers such as JPM.

SEC allows 10 requests a second per address, which one person never gets near.

## Login inside the app

Screens packed inside the app cannot rely on the browser cookie as the hosted screens do. The app signs in once in a small window that opens the terminal's Cloudflare Access login, as doc 04 already describes (emailed code). The native layer keeps the Access token it receives and sends it with every server call. When it expires (7 days) the app asks for the code again. Nothing about Access itself changes.

## Updates and testing

- Every screen change now needs an app release, because the screens live in the app. The updater built on 10 Dec already handles this and checks signatures.
- `experimental` becomes a beta app (the `beta` channel the update server already supports) that talks to the preview server and preview database. Jayden tries a feature in the beta app, approves, and it is released on the normal channel.
- Old app versions must keep working with a newer server for a while. The server routes gain fields but never lose or rename them, and `MIN_APP_VERSION` (already built) blocks versions that are too old.
- Builds need to run for Mac and Windows on each release. That is the open question from doc 10 about using GitHub Actions or something simpler.

## Security and privacy

- Fund data on the device is kept between sessions and wiped on sign out (Jayden, 11 Dec).
- The device database is protected only by the computer's own disk encryption. Everyone should have FileVault (Mac) or BitLocker (Windows) on.
- The server still checks every write. A changed local copy cannot book anything.
- Doc 10 said the app never holds a provider key. That changes if devices fetch market data, see decision 1.

## Server speed fixes that still matter

The sync and write requests still pay the round trip, so two small fixes are worth doing.

1. **Remember the signed-in user for a minute** in the Worker instead of looking them up on every request. Saves one database query per request.
2. **Run our server code next to the database** with Cloudflare's Smart Placement. Today the code runs in Singapore, near Jayden, and every query crosses to Europe and back. With placement the code runs in Europe beside the database, so a request crosses once, however many queries it makes. It is one line in the config and needs no app change.

## What this changes in earlier decisions

Jayden's direction of 11 Dec overrides the items below. Each needs a yes before the other docs are updated.

| Earlier decision | Where | What changes |
| --- | --- | --- |
| Hosted screens (Option A), merges update every app with no release | Doc 10, decided 10 Dec | Screens packed in the app (Option B). Every screen change becomes an app release |
| The app never holds a provider key, keys only in Cloudflare secrets | Docs 05, 06, 10 | Depends on decision 1. With own keys, each person's key sits in their keychain |
| All outside data is fetched by the server, never by the browser or app | Docs 01, 05, 06 | The app's native layer fetches SEC and market data. Screens still never call outside services themselves |
| Shared credit budget with lanes (quotes 70%, pages 95%), R2 market cache | Doc 05, PR 8 | Removed. Each device manages its own provider limits |
| Directory in D1, imported by script and a weekly GitHub job | Docs 03, 09, PR 7 | Built on each device. Weekly job and D1 tables removed |
| SEC contact email is the signed-in user's email | Decided 10 Dec | Unchanged, now sent from the device |
| Offline keeps data only until restart, unless bundled screens | Doc 10 | The app opens offline with everything it last saw. Still read-only |
| Experimental = the preview website | Project rule, doc 09 | Experimental = a beta app on the preview server. Merging to `main` only after Jayden approves stays the same |
| Cloudflare Access only, emailed code in an app window | Doc 04 | Unchanged |
| Stay on Cloudflare, no own server | Decided 10 Dec | Unchanged, the server just does less |
| Offline writes never allowed | Doc 10 | Unchanged |

## Phases

| Phase | What | Result |
| --- | --- | --- |
| 1 | Server fixes above | Every request faster, no app change |
| 2 | Native layer for network calls, local SQLite, sync route, sign-in window | Fund screens open instantly, one tiny request every 30 s |
| 3 | Directory built and searched on the device, server directory removed | Instant search, D1 write problem gone |
| 4 | SEC fundamentals and filings fetched by the device | FA and FIL open instantly after the first view |
| 5 | Market data fetched by the device, server market routes removed | GP, DES and quotes off the server |
| 6 | Screens packed into the app, beta channel for experimental, browser version retired | App opens instantly, even offline |

Phases 1 to 5 still work with today's hosted screens, so each can be tried on experimental on its own. Phase 6 is the switch.

## Decisions (Jayden, 11 Dec 2026)

1. Fund data stays on the device between sessions, wiped on sign out.
2. The app is the platform. It fetches SEC and market data itself.
3. Each person enters their own Twelve Data key in the app (kept in the computer's keychain).
4. The browser version is retired once the app has everything. Until then a deployed website keeps using the server's market, SEC and directory routes.
5. Each device builds its own ticker directory from the public files.
6. Shared data syncs at app start, once a day, after writes, and when a screen shows shared data. Not on a fixed 30 second timer.
7. Build every phase, not only the server fixes.

## Still to do after the first build

- Jayden builds the beta app on his Mac (needs his update signing key) and tries it against the experimental server.
- Done (11 Dec 2026, Jayden approved). The server's market, fundamentals, listings and directory routes, the directory tables, `provider_usage`, the R2 market cache, the weekly import job and the browser website are removed. Manual prices stay on the server.
- Done. Docs 01, 05, 06, 09 and 10 carry short notes that match this doc.
