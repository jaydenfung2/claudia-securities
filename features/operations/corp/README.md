# CORP feature brief

## Summary

| | |
|---|---|
| Command | CORP |
| Aliases | CA |
| Name | Corporate actions & NAV |
| Group | operations |
| Owner | @jaydenfung2 |
| Minimum role | view (trade to record actions and NAV snapshots, admin to delete actions) |

## What it is for

Tracks corporate actions (splits, dividends, ticker changes), projects dividend income from current portfolio holdings converted to GBP, and maintains the daily portfolio NAV ledger. Uses the existing core `/api/corp/*` routes with no feature API or migration files.

## Command line

| Sub-page | Shows |
|---|---|
| (default) | Corporate actions list, entry form (`trade+`) with live split/dividend preview, and delete (`admin`) |
| DIV | Projected dividend calendar, monthly GBP totals, and CSV-exportable schedule |
| NAV | NAV history chart, daily snapshot form (`trade+`), and return ledger |

| Option | Values | Default |
|---|---|---|
| type | `split`, `dividend`, `ticker_change` | all |

Examples

```
CORP
CORP NVDA
CORP DIV
CORP NAV
```

## API

| Route | Purpose | Role |
|---|---|---|
| `GET /api/corp/actions` | List corporate actions (optional `securityId`) | view |
| `POST /api/corp/actions` | Create a corporate action | trade |
| `DELETE /api/corp/actions/:id` | Delete a corporate action | admin |
| `GET /api/corp/nav` | List NAV snapshots (optional `portfolioId`) | view |
| `PUT /api/corp/nav` | Upsert a daily NAV snapshot | trade |

## Calculations

All pure calculations live in `corpMath.ts`:

- `previewSplitImpact(quantity, avgCost, ratio)` computes post-split shares, adjusted average cost, and notional delta.
- `projectDividendSchedule(actions, positionsBySecurityId, fxToGbp)` filters dividends for positive held positions, converts to GBP (`GBP = 1`, `GBX = 0.01`, otherwise supplied FX or `null`), and aggregates monthly and annual GBP totals.
- `computeNavReturns(entriesNewestFirst)` computes cash %, daily return %, and cumulative return % chronologically while returning newest-first rows.
