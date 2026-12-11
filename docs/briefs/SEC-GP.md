# SEC GP feature brief

Draft v0.1, 10 Dec 2026. Design only, not agreed yet.

## Summary

| | |
|---|---|
| Command | SEC, sub-page GP |
| Aliases | none |
| Name | Price graph |
| Group | reference |
| Owner | @jaydenfung2 |
| Minimum role | view |
| Status | idea |

## What it is for

A clean line chart of a security's price over any period, with the fund's own buys and sells marked on it. Used to check how a name has moved, when the fund got in, and how it compares with the market. It is the second most opened page after DES, so it is built so that most opens cost no credits at all.

## Command line

| Part | Rule |
|---|---|
| Ticker | required. With no ticker it uses the link group's active ticker |
| Default page | One year of daily closes in the security's own currency |

| Sub-page | Shows |
|---|---|
| GP | Price line chart, volume bars underneath, trade markers |

| Option | Values | Default |
|---|---|---|
| range | 1D, 5D, 1M, 3M, 6M, YTD, 1Y, 3Y, 5Y, MAX | 1Y |
| ccy | local, GBP | local |
| vs | a second ticker such as SPY or QQQ, rebased to 100 | none |
| ma | 0, 20, 50, 200 (moving average overlay) | 0 |

Range can also be changed by buttons above the chart, which rewrite the URL so the back button works.

Examples

```
SEC NVDA GP
SEC NVDA GP range=5Y
SEC NVDA GP range=1D
SEC NVDA GP ccy=GBP
SEC NVDA GP vs=SPY range=3Y
SEC VOD GP
```

## Data

| Reads | From |
|---|---|
| Daily bars | `/api/market/bars/:listing?interval=1day` (new) |
| Intraday bars | `/api/market/bars/:listing?interval=5min` (new, 1D and 5D only) |
| GBP/USD daily rates | `/api/market/bars/FX:GBPUSD?interval=1day` (only when ccy=GBP) |
| Fund trades in this security | `/api/portfolio/:id/trades?security=` |
| Typed-in closes for London stocks | `/api/market/prices/:securityId` |

No writes. No own D1 tables.

| Outside data | Route | Refresh | Twelve Data credits |
|---|---|---|---|
| `/time_series` 1day, `outputsize=5000` | `/api/market/bars` | Full history once, then kept until the next US close | 1 a ticker a day at most |
| `/time_series` 5min, `outputsize=390` (5D) | `/api/market/bars` | Cached 5 minutes while the market is open, until next open when closed | 1 per 5 minutes per ticker being watched intraday |
| `/time_series` GBP/USD 1day | `/api/market/bars` | Once a day, shared by every chart | 1 a day in total |

### Why this is cheap

One `/time_series` call returns up to 5,000 bars for 1 credit, which is about 20 years of daily closes. So the Worker always asks for the whole history once and serves every range (1M, 1Y, MAX) by slicing it, never by calling again.

Storage. Daily bars go into an R2 object per listing (`bars/1day/XNAS/NVDA.json`, a few hundred KB) with the Cache API in front. R2 is already bound in `wrangler.jsonc` and its free tier is far larger than this needs. D1 is avoided on purpose because 5,000 rows per new ticker would eat into the 100,000 daily row writes for no benefit. `prices_daily` stays the store of official closes for held securities, used for valuation, and is not replaced.

Freshness. A stored history is fresh until the next US close plus a margin (say 21:30 UK time). Between a close and the next fetch, GP appends today's price from the shared price store so the line still ends at the live price without a new call.

Currency. `ccy=GBP` divides each close by that day's GBP/USD rate in the browser. This avoids `/time_series/cross`, which costs 5 credits a symbol.

Adjustment. Twelve Data adjusts daily bars for splits by default. Dividends are not added back, so this is a price chart, not a total return chart. The chart says so in its footnote.

## Calculations

All in the browser, on the sliced bars.

- Change and % change over the chosen range, high and low in range.
- Rebasing to 100 for the `vs` overlay, and the gap between the two at the end.
- Simple moving averages for `ma`.
- Trade markers. Each fund trade drawn at its trade date and price, blue triangle up for buys, outline triangle down for sells, with a tooltip of quantity and price.

## Screens

Range buttons and option toggles in one row above the chart. Main area is the price line in the theme's accent blue on the window background, light grid, right-hand price axis. Volume bars below in a muted grey, a fifth of the height. Hovering shows a crosshair with date, close and volume. A one-line summary under the buttons reads, for example, "1Y +142.3%, high 152.89, low 61.20".

London securities on the free plan show the typed-in closes from `prices_daily` as a step line, with a note that the history is only as long as what has been typed in.

The chart component goes into `/shared` so PORT and later features can reuse it. It takes its colours from the theme config only.

## Edge cases

- Credits used up on first open of a ticker. Shows "History not loaded yet, provider limit reached. Try again in a minute" with the remaining wait, and draws today's quote as a single point.
- The minute limit (8 credits) is shared with price polling. A chart request queues behind at most one polling batch and shows a loading state with "waiting for provider".
- 1D outside market hours shows the last session.
- A ticker with less history than the range asked for shows what exists, and the range button reads "MAX" instead.
- `vs` ticker unknown. One-line notice, chart without the overlay.
- Market holidays need no handling, because the bars simply skip them.

## Out of scope

Candlesticks, drawing tools, log scale, more than one comparison line, technical indicators beyond moving averages (see TECH in the summary). Total return including dividends.

## Open questions

1. Is R2 for cached bars fine, or would you rather keep everything in D1 for simplicity.
2. Default range 1Y, or YTD.
3. Should 1D and 5D (intraday, the only part that keeps costing credits) be in the first build or left for later.
