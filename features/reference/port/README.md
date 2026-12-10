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

Shows what the fund holds right now. Anyone opening the terminal uses it first to see positions, cost and realised P&L, and later live value and unrealised P&L once prices arrive in step 3.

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
| sort | symbol, qty, cost, pnl | symbol |

Examples

```
PORT
PORT MSFT
PORT TRADES
PORT MSFT TRADES
PORT CLOSED sort=pnl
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

No own tables. No outside data until step 3.

## Calculations

Cost of each holding is quantity times average cost, in the security's currency. Totals are only shown per currency until FX arrives in step 3. All in the browser.

## Screens

Default page is one table with columns Symbol, Exchange, Name, Currency, Quantity, Avg cost, Cost, Realised P&L. A totals row per currency. Clicking a row sets the active ticker. The status bar shows the row count and "no prices yet".

## Edge cases

No positions shows "No holdings yet. Book a trade with TRADE." Unknown ticker shows search results. A ticker not held shows "Not held" with its past trades.

## Out of scope

Prices, market value, unrealised P&L and NAV (step 3). Booking or editing trades (TRADE).

## Open questions

None.
