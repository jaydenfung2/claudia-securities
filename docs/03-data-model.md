# 03 Data model

Draft v0.1, 10 Dec 2026

All fund data lives in D1, Cloudflare's SQL database, which uses SQLite syntax. Real holdings and trades are stored here. There are no fake portfolios.

## Principles

1. **One ID per security.** Every security has an internal `security_id`. Provider symbols live in a mapping table, so no feature converts tickers itself.
2. **Trades are the source of truth.** Positions are derived from trades and can always be rebuilt from them.
3. **Nothing is deleted.** Records are cancelled or superseded, never removed, so history and the audit trail stay complete.
4. **UTC underneath, UK time on screen.** Timestamps are stored as ISO 8601 UTC text. The shell converts to Europe/London for display.
5. **Money is stored as integers in minor units** where exact (cash), and as decimals stored as text where precision matters (prices, quantities). No floating point for booked amounts.
6. **Every row a person can edit has a `version` column** for the first-save-wins rule.

## Core tables

These live in `core/migrations` and change only through a reviewed migration.

### users

| Column | Type | Notes |
|---|---|---|
| user_id | TEXT PK | |
| email | TEXT UNIQUE | Matches the Cloudflare Access identity |
| username | TEXT UNIQUE | Shown in the UI |
| initials | TEXT | Shown on trades and log entries |
| role | TEXT | `view`, `trade` or `admin` |
| active | INTEGER | 0 or 1 |
| created_at | TEXT | UTC |

### securities

| Column | Type | Notes |
|---|---|---|
| security_id | TEXT PK | Internal ID |
| symbol | TEXT | Display symbol, e.g. `MSFT` |
| exchange | TEXT | MIC code, e.g. `XNAS` |
| name | TEXT | |
| asset_class | TEXT | equity, etf, option, future, fx, cash, bond |
| currency | TEXT | ISO 4217 |
| isin | TEXT | Where known |
| active | INTEGER | |

### security_directory

Read-only lookup of every listed ticker (US only so far, from the Nasdaq Trader symbol files, migration 0005). Separate from `securities`, which holds only what the fund trades or holds. `directory_id` is `<MIC>:<SYMBOL>` (for example `XNAS:NVDA`). Searched with full-text search through `/api/directory/search`. `POST /api/directory/:id/promote` creates the `securities` row on first use (trade or admin role, audited). The importer is re-runnable and marks tickers that disappear from the files inactive, never deleted.

### security_aliases

Maps each provider's symbol to our ID. Unique on (provider, provider_symbol).

| Column | Type |
|---|---|
| security_id | TEXT FK |
| provider | TEXT |
| provider_symbol | TEXT |

Search uses a full-text index (FTS5) over symbol, name and ISIN.

### portfolios

| Column | Type | Notes |
|---|---|---|
| portfolio_id | TEXT PK | |
| name | TEXT | |
| base_currency | TEXT | GBP unless decided otherwise |
| strategy | TEXT | Free text for now |

### trades

| Column | Type | Notes |
|---|---|---|
| trade_id | TEXT PK | |
| portfolio_id | TEXT FK | |
| security_id | TEXT FK | |
| side | TEXT | buy, sell, short, cover |
| quantity | TEXT | Decimal |
| price | TEXT | Decimal, in the security's currency |
| fees | TEXT | Decimal |
| trade_date | TEXT | UK trade date |
| settle_date | TEXT | |
| status | TEXT | booked, cancelled, amended |
| supersedes | TEXT | trade_id this one amends |
| note | TEXT | |
| created_by | TEXT FK users | Set by the API from the login, never by the browser |
| created_at | TEXT | UTC |
| version | INTEGER | |

### positions

A cached view of trades, rebuilt by the API after every booked trade.

| Column | Type |
|---|---|
| portfolio_id | TEXT |
| security_id | TEXT |
| quantity | TEXT |
| avg_cost | TEXT |
| realised_pnl | TEXT |
| updated_at | TEXT |

### corporate_actions

Splits, dividends and ticker changes. Applied to positions on the effective date.

| Column | Type |
|---|---|
| action_id | TEXT PK |
| security_id | TEXT |
| type | TEXT |
| effective_date | TEXT |
| ratio_or_amount | TEXT |
| created_by | TEXT |

### prices_daily

Closing prices only. Intraday prices stay in the Worker cache and are never written to D1.

| Column | Type |
|---|---|
| security_id | TEXT |
| date | TEXT |
| close | TEXT |
| source | TEXT |

### fx_daily

| Column | Type |
|---|---|
| pair | TEXT |
| date | TEXT |
| rate | TEXT |

### nav_history

| Column | Type |
|---|---|
| portfolio_id | TEXT |
| date | TEXT |
| nav | TEXT |
| cash | TEXT |

### audit_log

See 04.

## Feature tables

Each feature owns its tables, named with its command prefix (`pmdesk_`, `risk_`, `log_`, `task_`). They live in the feature's `migrations/` folder and are reviewed by the feature owner. Python model output goes in `model_` tables, owned by `/models`.

A feature reads shared data through the core API (for example `/api/portfolio`), not by querying core tables directly from its own code.

## Two people editing one record

The first save wins.

1. Every editable row has `version INTEGER NOT NULL DEFAULT 1`.
2. The browser sends the version it loaded with every update.
3. The API runs `UPDATE ... SET ..., version = version + 1 WHERE id = ? AND version = ?`.
4. If no row changed, the API returns 409. The page shows "Someone else changed this. Refresh to see their version" and keeps the person's unsaved input on screen so they can copy it.

## Migrations

- Each migration is a numbered SQL file. Core migrations live in `core/migrations`, feature migrations in each feature's `migrations/`.
- A build step gathers them into the root `migrations/` folder in a fixed order (core first, then features by name).
- Migrations only add. Dropping or renaming a column needs a two-step change across two releases.
- A GitHub Actions workflow applies migrations to production after merge, using a Cloudflare API token saved as a GitHub secret.
- Everyone tests a migration on their local copy first.

## Backups

- D1 point-in-time restore covers the last 7 days on the free plan.
- A weekly job exports the database to R2 and keeps 12 weeks.
- A nightly job copies production into the preview database for pull request previews and local work.

## Size budget

With daily closes for 2,000 securities over 10 years (about 5 million rows at under 100 bytes each), D1 stays well under 500 MB. Tick or minute data is out of scope for D1.
