# OPTS feature brief

## Summary

| | |
|---|---|
| Command | `OPTS` |
| Aliases | `OPT` |
| Name | Options chain, IV skew & strategy payoff |
| Group | `analytics` |
| Owner | `@jaydenfung2` |
| Minimum role | `view` |
| Status | `building` |

## What it is for

Displays 15-minute delayed US equity/ETF options chains from Cboe (bid/ask, volume, OI, IV, Greeks, expected move, max pain), plots IV smile/skew and ATM term structure, and includes a multi-leg strategy payoff calculator with shared saved structures in D1.

## Command line

- `OPTS NVDA` — Options chain for NVDA with expiry tabs and summary stats
- `OPTS NVDA SKEW` — IV smile by strike and ATM volatility term structure
- `OPTS NVDA CALC` — Multi-leg strategy payoff & Greeks calculator + saved team strategies
