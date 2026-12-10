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

Finds any ticker and gives it a page. SEC <ticker> opens DES, with GP for the price graph and PRICE for daily closes. Any US ticker in the directory can be looked at without becoming a security. Admins add anything else (for example London stocks) by hand. Traders type in closes for London stocks on PRICE.

## Command line

| Part | Rule |
|---|---|
| Ticker | optional. With a ticker and no sub-page it opens DES. Use EXCHANGE:SYMBOL (for example XNAS:NVDA) to pick an exchange |
| Default page | One search box over the securities table and the ticker directory |

| Sub-page | Shows |
|---|---|
| (default) | Search. Click a row to make it the active ticker and open DES |
| DES | Header with logo, quote strip, 52-week range, our position, identifiers |
| GP | Daily price chart with volume, trade markers, comparison and moving average |
| PRICE | Quote panel, table of daily closes, entry form for hand-priced securities (trade) |
| ADD | Add-by-hand form for securities not in the directory (admin) |
| EDIT | Edit name, ISIN, asset class, active (admin) |

| Option | Page | Values | Default |
|---|---|---|---|
| range | GP | 1W, 1M, 3M, 6M, YTD, 1Y, 3Y, 5Y, 10Y, 20Y, MAX | 1Y |
| bar | GP | 1D, 1W, 1M, 3M | 1D |
| ccy | GP | GBP (anything else is local) | local |
| vs | GP | another ticker, both lines rebased to 100 | none |
| ma | GP | 20, 50, 200 | none |
| days | PRICE | 30, 90, 250, 1000 rows (days, weeks or months by period) | 30 |
| period | PRICE | D, W, M (daily, weekly, month-end) | D |

Examples

```
SEC
SEC NVDA
SEC NVDA DES
SEC NVDA GP range=5Y bar=1W
SEC NVDA GP vs=SPY
SEC NVDA GP ccy=GBP
SEC VOD PRICE
SEC NVDA PRICE period=M
SEC ADD
SEC VOD EDIT
```

Daily data only for now. Intraday charts, the EDGAR company block on DES, the HP alias and admin overrides of provider closes are not built yet.

## Data

| Reads | From |
|---|---|
| securities | /api/securities/search, /api/directory/search, /api/listings/resolve |
| market | /api/market/quotes (through the shared price store), /api/market/history, /api/market/logo, /api/market/prices |
| portfolio | positions and trades of the one fund, for DES and the GP trade markers |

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
