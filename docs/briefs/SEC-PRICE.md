# SEC PRICE feature brief

Draft v0.1, 10 Dec 2026. Design only, not agreed yet. Replaces the PRICE row in the SEC brief.

## Summary

| | |
|---|---|
| Command | SEC, sub-page PRICE |
| Aliases | HP (historical prices) |
| Name | Prices |
| Group | reference |
| Owner | @jaydenfung2 |
| Minimum role | view (typing in a close needs trade, overriding a provider close needs admin) |
| Status | live today as the typed-in close form, this brief evolves it |

## What it is for

Today PRICE is only a form for typing in London closing prices, because the free plan does not price London. This brief turns it into the price page for every security. It shows where the price is now, a table of daily closes that can be checked against a broker statement, and which close the fund uses for valuation. Typing in a close stays, but only where it is needed.

## Command line

| Part | Rule |
|---|---|
| Ticker | required |
| Default page | Quote panel plus the last 30 trading days of closes |

| Sub-page | Shows |
|---|---|
| PRICE | Quote panel, daily close table, and the entry form when the security is priced by hand |

| Option | Values | Default |
|---|---|---|
| days | 30, 90, 250, 1000 | 30 |
| period | D, W, M (daily, weekly or month-end closes) | D |
| ccy | local, GBP | local |

Examples

```
SEC NVDA PRICE
SEC NVDA PRICE days=250 period=M
SEC VOD PRICE
SEC VOD HP
```

## How a security is priced

Each security gets one pricing source, shown at the top of the page.

| Source | Who | Today |
|---|---|---|
| Provider | US listings, from Twelve Data | Live quote and stored daily close |
| Manual | London and anything else the free plan does not cover | Close typed in by a trader |

The source follows from `TWELVE_DATA_PRICED_MICS`, which already exists. No new setting. When a paid plan later covers London, London securities move to Provider with no code change, and their typed-in history stays in `prices_daily` with source `manual`.

## Data

| Reads | From |
|---|---|
| Quote | `/api/market/quotes` (shared price store) |
| Daily closes | `/api/market/bars/:listing` (from GP) merged with `/api/market/prices/:securityId` |
| GBP/USD | the same FX bars as GP |

| Writes | Table | Who can |
|---|---|---|
| Typed-in close for a manual security | `prices_daily` (source `manual`), `audit_log` | trade |
| Override of a provider close (rare, for a bad print) | `prices_daily` (source `override`), `audit_log` | admin |

| Outside data | Route | Refresh | Twelve Data credits |
|---|---|---|---|
| Quote | `/api/market/quotes` | As doc 05 | Usually 0, shared with other windows |
| Daily bars | `/api/market/bars` | As GP | 0 when GP has loaded the ticker today, else 1 |

### The close the fund uses

`prices_daily` stays the single store of official closes for valuation. Order of preference for any day is override, then manual, then provider. The UK-close Cron snapshot in doc 05 writes provider closes for held US securities each day (one batched `/quote` or `/eod` call, 1 credit per held symbol). Tickers that are only browsed never reach D1.

## Calculations

In the browser.

- Day change and % change for each row against the previous row.
- Weekly and month-end closes picked from the daily list.
- GBP column using that day's GBP/USD close, and GBX to GBP at exactly 0.01 for London.

## Screens

1. Quote panel. Last, change, %, open, high, low, previous close, volume, market open or closed, source and age. For a manual security this shows the latest typed-in close and its date, and turns grey with "Close is N days old" after two UK trading days without one.
2. Close table. Date, close, change, change %, GBP value, source. Rows with source `manual` or `override` are marked so a reader can tell them from provider data.
3. Entry form, under the table, only for manual securities and only for trade users. Same fields as today (date, close in pence for GBX). It also warns when the typed close is more than 15% away from the previous close, as a guard against typing pounds instead of pence.
4. Admins see a small "Override" link on provider rows, which opens the same form with a required reason that goes into the audit log.

A "Copy" button copies the table as tab-separated text for pasting into a spreadsheet.

## Edge cases

- Missing manual closes. Gaps show as empty rows on UK trading days, so a trader can see what to fill in.
- Two traders typing the same day's close. The second gets the conflict message from the version check.
- Weekend or UK holiday date typed in. Refused with one line, using `core/calendar`.
- A held US security when credits are used up. The table still shows stored closes from `prices_daily`, the quote panel shows its age.

## Out of scope

Bid and ask, order book, intraday tick tables. Bulk upload of closes from a file (could come later as `SEC PRICE IMPORT`). Corporate action adjustments to typed-in history.

## Open questions

1. Should the HP alias exist, or is `SEC <ticker> PRICE` enough.
2. Is the 15% sanity warning the right threshold.
3. Do you want admin overrides of provider closes at all, or should provider closes be read only.
