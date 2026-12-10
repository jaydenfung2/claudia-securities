# TRADE feature brief

## Summary

| | |
|---|---|
| Command | TRADE |
| Aliases | BOOK |
| Name | Trade blotter |
| Group | operations |
| Owner | @jaydenfung2 |
| Minimum role | trade (view can open it read-only) |
| Status | idea |

## What it is for

Records trades in our own book (no broker orders). Every booked, amended or cancelled trade rebuilds positions and writes an audit row. This is how real holdings get into the system, including the opening positions.

## Command line

| Part | Rule |
|---|---|
| Ticker | optional. With a ticker the new-trade form starts on that security |
| Default page | New-trade form above today's trades |

| Sub-page | Shows |
|---|---|
| (default) | New-trade form and today's trades |
| BLOTTER | All trades with filters, amend and cancel |

| Option | Values | Default |
|---|---|---|
| date | a trade date | today (UK) |

Examples

```
TRADE
TRADE MSFT
TRADE BLOTTER
TRADE BLOTTER date=2026-12-10
```

## Data

| Reads | From |
|---|---|
| securities | /api/securities |
| trades | /api/portfolio/:id/trades |

| Writes | Table | Who can |
|---|---|---|
| Book a trade | trades, positions, audit_log | trade, admin |
| Amend a trade (books a new trade that supersedes it) | trades, positions, audit_log | trade, admin |
| Cancel a trade | trades, positions, audit_log | trade, admin |

Writes go through new core routes `POST /api/portfolio/:id/trades`, `POST .../trades/:tradeId/amend`, `POST .../trades/:tradeId/cancel`, since trades are a core table. First save wins on amend and cancel.

## Calculations

Positions rebuilt from trades in the same database batch as the trade (average cost, fees go to realised P&L). Settle date defaults to trade date plus two business days.

## Screens

Form fields: side (buy, sell, short, cover), security (search as you type), quantity, price, fees, trade date, settle date, note. Enter books. A one-line confirmation shows the trade and the new position. Below it, today's trades table with booked by initials and UK time.

## Edge cases

Selling more than held asks to confirm it will go short. Unknown security offers to add it (admin) via SEC. Two people amending the same trade gets the conflict message.

## Out of scope

Broker orders, allocations across portfolios, cash movements other than trades.

## Opening positions

Decided by Jayden, 10 Dec 2026. Existing holdings are entered as ordinary trades on the dates they were actually bought, so back-dated trade dates are allowed (never future ones).

## Open questions

None.
