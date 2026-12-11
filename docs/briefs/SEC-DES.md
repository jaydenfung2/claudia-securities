# SEC DES feature brief

Draft v0.1, 10 Dec 2026. Design only, not agreed yet.

## Summary

| | |
|---|---|
| Command | SEC, sub-page DES |
| Aliases | none (SEC with a ticker and no sub-page opens DES) |
| Name | Security description |
| Group | reference |
| Owner | @jaydenfung2 |
| Minimum role | view |
| Status | idea |

## What it is for

The one page that answers "what is this and do we own it". Anyone in the team opens it when a ticker comes up, to see what the company is, where it trades, how the price sits against its year, and what the fund holds. It is the landing page for every ticker, so it must be cheap enough to open all day on the free plan.

## Command line

| Part | Rule |
|---|---|
| Ticker | required. With no ticker it uses the link group's active ticker, or shows the SEC list if there is none |
| Default page | `SEC <ticker>` with no sub-page opens DES (today it opens a details view, DES replaces it) |

| Sub-page | Shows |
|---|---|
| DES | Description, quote strip, 52-week range, fund position, identifiers |

No options.

Examples

```
SEC NVDA
SEC NVDA DES
SEC XNAS:NVDA DES
SEC VOD DES
```

## Which tickers it works for

A ticker can be in two places. `securities` holds what the fund trades or holds, and `security_directory` holds about 12,900 US listings from the Nasdaq files. Today the command bar resolves tickers against `securities` only, so `SEC NVDA DES` would fail for a ticker the fund has never traded.

Proposal. The resolver falls back to the directory, read only. Looking at a ticker never promotes it into `securities`, so the securities table stays the fund's own universe. Market data for a ticker that is only in the directory is keyed by its listing (`XNAS:NVDA`), not by a security ID, and nothing about it is written to D1. Promotion still happens on first trade, as agreed.

## Data

| Reads | From |
|---|---|
| Name, exchange, asset class, currency | `securities`, or `security_directory` when not promoted |
| Fund position, average cost, last trade | `/api/portfolio/:id/positions`, `/api/portfolio/:id/trades` (held securities only) |
| Latest quote with 52-week range | `/api/market/quotes` through the shared price store |
| Logo | `/api/market/logo/:listing` (new) |
| Industry, fiscal year end, shares outstanding | `/api/fundamentals/:listing/filings` (new, SEC EDGAR, shared with FA) |

| Writes | Table | Who can |
|---|---|---|
| Description text (optional, see open questions) | `securities.description` (new column) | admin |

| Outside data | Route | Refresh | Twelve Data credits |
|---|---|---|---|
| Quote (`/quote`) | `/api/market/quotes` | Shared with every other window, same freshness rules as doc 05 | 1 a symbol, usually 0 because the cache already has it |
| Logo (`/logo`) | `/api/market/logo/:listing` | Cached 30 days in R2 | 1 a symbol, once a month |
| EDGAR submissions and company concept | `/api/fundamentals/:listing` | As FA, cached in R2 | 0 (not Twelve Data) |

### What the free plan gives and what it does not

Twelve Data's `/profile` (sector, industry, CEO, employees, description) costs 10 credits and needs the Grow plan. `/statistics` (market cap, P/E, beta) costs 50 credits and needs Pro. So on the free plan the description page cannot come from Twelve Data alone.

The free `/quote` response is richer than the one the price store uses today. It also carries open, high, low, volume, average volume, change, percent change and a `fifty_two_week` block (low, high and distance from each). The adapter should keep those fields so DES needs no extra call.

## Calculations

All in the browser.

- Position in 52-week range as a percentage, from the quote.
- Market value of the fund's holding, and its GBP value with the FX rate the price store already holds.
- Market cap, when EDGAR gives shares outstanding, as price times shares. Labelled "approx." because the share count is from the last filing.

## Screens

One page in three blocks, no tabs.

1. Header line. Logo, symbol, exchange, name, asset class, currency. A small tag reads "Held" or "Not held".
2. Quote strip. Last, change, change %, open, high, low, volume against average volume, and a thin 52-week range bar with today's price marked in blue. Source and age in the status bar as for every window.
3. Two columns underneath.
   - Left, Company. Industry (from EDGAR's SIC description), fiscal year end, shares outstanding with its "as at" date, approx. market cap, and the description text if one exists.
   - Right, Our position. Quantity, average cost, market value in local currency and GBP, unrealised P&L, date of first and last trade. Links to `PORT <ticker>` and `TRADE <ticker>`. Not held shows "Not held" and a `TRADE <ticker>` link.

Identifiers (MIC, internal ID or directory ID, ISIN if known, CIK) sit in a single muted line at the foot.

## Edge cases

- London and other non-US securities. No quote on the free plan, no EDGAR data. The quote strip shows the last typed-in close from `prices_daily` with its date, and the Company block shows only what is in `securities`.
- ETFs. EDGAR has little for most ETFs, so the Company block shows "Fund" and nothing else.
- Credits used up. The quote strip shows the last cached quote in grey with its age. Logo falls back to the first letter of the symbol in a circle.
- Directory ticker that has since been delisted (directory `active = 0`). A one-line notice under the header.
- Unknown ticker opens search results, as for every command.

## Out of scope

Analyst ratings, price targets, earnings dates, dividends and full financial statements. They need a paid plan (see the summary). Peer lists. News.

## Open questions

1. Jayden asked for EDGAR fundamentals on 10 Dec, so EDGAR is in. The contact email for its User-Agent is asked in the FA brief.
2. Should the description paragraph be typed by an admin (free, accurate, slow) or left out until a paid provider supplies it.
3. Should `SEC <ticker>` with no sub-page open DES (recommended) or keep today's details view.
