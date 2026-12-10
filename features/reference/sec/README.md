# SEC feature brief

## Summary

| | |
|---|---|
| Command | SEC |
| Aliases | none |
| Name | Securities master |
| Group | reference |
| Owner | @jaydenfung2 |
| Minimum role | view (adding and editing needs admin) |
| Status | idea |

## What it is for

Lists and maintains the securities table, so every ticker in the terminal has one internal ID. US tickers come from the ticker directory and are added automatically on first trade. Admins add anything else (for example London stocks) here by hand.

## Command line

| Part | Rule |
|---|---|
| Ticker | optional. With a ticker it shows that security's details |
| Default page | Search box and list of all active securities |

| Sub-page | Shows |
|---|---|
| (default) | List and search |
| ADD | Add-by-hand form for securities not in the directory (admin) |
| EDIT | Edit name, ISIN, asset class, active (admin) |
| PRICE | Closing prices and a form to type one in, needs a ticker (trade) |

No options.

Examples

```
SEC
SEC VOD
SEC ADD
SEC VOD EDIT
SEC VOD PRICE
```

## Data

| Reads | From |
|---|---|
| securities | /api/securities/search, /api/securities/resolve |
| market | /api/market/prices, /api/market/quotes (through the shared price store) |

| Writes | Table | Who can |
|---|---|---|
| Add | securities, audit_log | admin |
| Edit | securities, audit_log | admin |
| Type a close | prices_daily, audit_log | trade |

No own tables. ADD is manual only: the form has no search.

## Calculations

None.

## Screens

Form fields: symbol, exchange (MIC list), name, asset class, currency, ISIN. Duplicate symbol on the same exchange shows one line. Edit locks symbol, exchange and currency (a ticker change is a corporate action).

## Edge cases

Two admins editing the same security gets the conflict message. A view or trade user sees the list without the add and edit buttons, and the server refuses their writes.

## Out of scope

Corporate actions, provider symbol aliases (added with the price provider in step 3).

## Open questions

None.
