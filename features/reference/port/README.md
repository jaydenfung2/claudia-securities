# PORT feature brief

## Summary

| | |
|---|---|
| Command | PORT |
| Aliases | none |
| Name | Portfolio holdings |
| Group | reference |
| Owner | @jaydenfung2 |
| Minimum role | view |
| Status | idea |

## What it is for

Shows what the fund holds right now. Anyone opening the terminal uses it first to see positions, cost, realised P&L, live price, market value and unrealised P&L.

## Command line

| Part | Rule |
|---|---|
| Ticker | optional. With no ticker it shows the whole book. With a ticker it shows that holding and its trades |
| Default page | Every open position in the Main fund |

| Sub-page | Shows |
|---|---|
| (default) | Open positions |
| CLOSED | Positions closed to zero, with their realised P&L |
| TRADES | Trades for the book, or for the ticker, newest first |

| Option | Values | Default |
|---|---|---|
| sort | symbol, qty, cost, pnl, value, upnl | symbol |

Examples

```
PORT
PORT MSFT
PORT TRADES
PORT MSFT TRADES
PORT CLOSED sort=pnl
PORT sort=value
```

## Data

| Reads | From |
|---|---|
| positions | /api/portfolio/:id/positions |
| trades | /api/portfolio/:id/trades |
| securities | /api/securities/resolve |

| Writes | Table | Who can |
|---|---|---|
| none | | |

No own tables. Prices come from the shared price store (/api/market/quotes), never fetched by PORT itself.

## Calculations

Cost of each holding is quantity times average cost, in the security's currency. Market value is quantity times price. Unrealised P&L is (price minus average cost) times signed quantity, so shorts work. GBP figures multiply the local figure by the FX rate (GBX to GBP is 0.01). The GBP total adds only rows with both a price and a rate and is marked * when rows are left out. All in the browser, exact decimals.

## Screens

Default page is one table with columns Symbol, Exchange, Name, Currency, Quantity, Avg cost, Price, Mkt value, Unrealised P&L, Mkt value GBP, Unrealised GBP, Cost, Realised P&L. A totals row per currency and a Total GBP row. A missing price shows "–" with the reason on hover; a typed-in close shows "M". Clicking a row sets the active ticker. The status bar shows the price source and age, or "book · no prices".

## Edge cases

No positions shows "No holdings yet. Book a trade with TRADE." Unknown ticker shows search results. A ticker not held shows "Not held" with its past trades.

## Out of scope

NAV. Booking or editing trades (TRADE).

## Open questions

None.
