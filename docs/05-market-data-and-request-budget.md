# 05 Market data and request budget

Draft v0.1, 10 Dec 2026

**Update, 11 Dec 2026 (doc 12).** The server no longer fetches market data. The desktop app's native layer fetches quotes, daily history, FX, logos and SEC fundamentals and filings on each device, using the person's own Twelve Data key kept in the computer's keychain. Each device manages its own credit limits and cache (code in `shared/devicedata`, reusing the adapters in `core/market`). The shared credit budget, the lanes, `provider_usage`, the `MARKET_CACHE` R2 bucket, the Workers cache and the routes `/api/market/quotes`, `/history` and `/logo` are gone. The ticker directory is built on the device from the public Nasdaq Trader and SEC files, with no `security_directory` table and no weekly import. What the server still keeps is manual daily prices, `GET` and `PUT /api/market/prices/<securityId>`, as shared fund data. The sections below describe the retired server design and stay as history.

The terminal must stay inside Cloudflare's free daily request allowance and each outside provider's free limits, however many windows people open. It does this with one shared price store in the browser, one batched request a minute and a cache in the Worker.

## Outside data

All outside data is fetched by the API layer, never by the browser, so keys stay in Cloudflare secrets.

| Data | Route | Refresh | Stored in D1? |
|---|---|---|---|
| Latest prices | `/api/market/quotes` | Once a minute while a market is open | No, Worker cache only |
| Daily closes | `/api/market/history` | Snapshot at UK close by Cron Trigger | Yes, `prices_daily` |
| FX rates | `/api/market/fx` | Once a minute, daily close snapshot | Daily close only, `fx_daily` |
| Options chains | `/api/market/options` | On request, cached 5 minutes | No |
| News | `/api/news` | Every 5 minutes | Headlines only, 30 days |
| Macro series (e.g. FRED) | `/api/market/macro` | Daily | Yes |

### One adapter per provider

Each provider sits behind an adapter in `core/market/providers/`, with the same functions (`quotes`, `history`, `fx`). Features never know which provider is in use. Swapping or adding a provider touches one file plus its rows in `security_aliases`.

### First provider: Twelve Data (chosen 10 Dec 2026)

Adapter `core/market/providers/twelvedata.ts`, key in the `TWELVE_DATA_API_KEY` secret.

- Free Basic plan: 8 credits a minute, 800 a day (UTC). One credit per symbol for quotes and FX. Its terms say Basic is not licensed for commercial use.
- Basic prices US listings and FX only. London (XLON) needs the Grow plan and is end of day only. Until then London holdings use closes typed in with `SEC <SYMBOL> PRICE` (stored in `prices_daily`, source `manual`). Upgrading needs no code change, only `TWELVE_DATA_PRICED_MICS` to include `XLON`.
- Ticker search no longer uses Twelve Data. The US ticker directory (table `security_directory`, loaded from the Nasdaq Trader symbol files by `npm run directory:import`) is searched locally through `/api/directory/search`, so searching costs no provider credits.
- London prices are in pence. London securities use currency `GBX`, converted to GBP at exactly 0.01.

### Credit guard

- `provider_usage` counts credits per provider per UTC day. Two lanes share that total. Live quote polling stops at 70% of the daily limit, and page loads (price history, logos) stop at 95%, so browsing tickers never starves the fund's live prices.
- An in-Worker minute window never spends more than the minute limit. Symbols that do not fit wait for the next poll and show their last price as stale.
- While a market is open a quote stays fresh for `390 min × symbols ÷ (70% of the daily limit)`, at least 60 s and at most 30 min, so the day's credits last a full US session. Closed-market quotes stay fresh for an hour.
- When no live price is available the API falls back to the last stored close, then reports why (`not_covered`, `budget`, `provider_error`, `no_key`).

### Price history and logos

- `/api/market/history/<MIC>:<SYMBOL>` asks Twelve Data for up to 5,000 daily bars (about 20 years) for 1 credit, stores them in the R2 bucket `pm-market-cache`, and serves every chart range and bar size from that copy. It refetches at most once after each US close (16:30 New York time).
- `/api/market/logo/<MIC>:<SYMBOL>` costs 1 credit and is kept for 30 days.
- Tickers that are only browsed are keyed by listing and never written to D1.

## Flow of a price

```
Windows ──► shared price store (browser)
              │  one batched request a minute, all tickers on screen
              ▼
            /api/market/quotes (Worker)
              │  answers from cache if under 60 s old
              ▼  only misses
            Provider adapter ──► price provider
```

1. Every window asks the shared price store in the browser for the tickers it shows. No window fetches prices itself.
2. The store collects every ticker on screen and sends one batched request a minute.
3. The Worker answers from the Cloudflare Cache API when the price is under 60 seconds old.
4. Only cache misses call the provider, batched into as few calls as the provider allows.
5. Because the cache is shared, five people watching the same names cost one provider call a minute, not five.

## Saving requests

- Polling pauses when the browser tab is hidden.
- Polling slows to every 15 minutes when both UK and US markets are closed (exchange calendars in `core/calendar`).
- Opening more windows costs nothing extra, because they share the batch.
- Static pages and bundles do not count towards the Workers request limit.
- Reads of slow-moving data (positions, log, tasks) are cached in the browser and refreshed only after a write or every 5 minutes.

## Rough daily budget

| Source | Calculation | Requests a day |
|---|---|---|
| Price batches | 5 people × 1 a minute × 600 minutes open | 3,000 |
| Page data loads | 5 people × 200 | 1,000 |
| Writes | 5 people × 50 | 250 |
| News and other | | 1,000 |
| Total | | about 6,000 |

This leaves a wide margin under 100,000. The risk is a bug that polls in a loop, which the counter below catches.

## Usage counter

- The API adds one to a per-day counter for each request (batched, written to D1 at most once a minute to save writes).
- The status bar shows today's count.
- At 80% of the daily limit every user sees a warning, and polling slows to every 5 minutes.
- At 95% polling stops and pages show their last data with its age.

## Data age on screen

Every window's status bar shows the source and the age of its prices ("prices up to 1 min old"). Prices older than 5 minutes during market hours are shown in grey.
