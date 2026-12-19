# DCF feature brief

## Summary

| | |
|---|---|
| Command | `DCF` |
| Aliases | `VAL` |
| Name | Valuation & DCF |
| Group | `analytics` |
| Owner | `@jaydenfung2` |
| Minimum role | `view` |
| Status | `building` |

## What it is for

Builds interactive 5-year and 10-year discounted cash flow models seeded from SEC EDGAR financials, live market quotes, optional US Treasury 10Y yields, and historical SPY beta. Includes CAPM WACC build-up, Gordon Growth and Exit EV/EBITDA terminal values, reverse DCF implied growth CAGR, Bear/Base/Bull scenarios, 2-way sensitivity matrices, a football field valuation range, and shared team model persistence in D1.

## Command line

- `DCF` — DCF valuation model (defaults to NVDA)
- `DCF NVDA` — Seeded model for NVDA
- `DCF NVDA years=10` — 10-year projection horizon
- `DCF NVDA SENS` — 2-way WACC vs terminal growth and growth vs exit multiple matrices
- `DCF NVDA FIELD` — Football field valuation range comparing 52-week range, DCF methods, and peer multiples
