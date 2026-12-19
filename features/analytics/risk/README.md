# RISK feature brief

## Summary

| | |
|---|---|
| Command | `RISK` |
| Aliases | `VAR` |
| Name | Portfolio risk & stress |
| Group | `analytics` |
| Owner | `@jaydenfung2` |
| Minimum role | `view` |
| Status | `building` |

## What it is for

Computes live portfolio risk metrics (Historical, Parametric, and deterministic Monte Carlo VaR & CVaR at 1-day and 10-day horizons, Sharpe, Sortino, max drawdown, gross/net exposure, per-position MCTR and Component VaR), historical and custom factor stress tests, liquidity days-to-liquidate at 10% and 20% ADV, and shared team risk limits persisted in D1.

## Command line

- `RISK` — Risk overview, VaR comparison, position risk decomposition, and team limits
- `RISK STRESS` — Preset historical shocks and custom equity/FX/rates stress tester
- `RISK LIQ` — Liquidity days-to-liquidate at 10%/20% ADV and Herfindahl concentration
- `RISK conf=99 days=252` — Override confidence level (95/99) and return lookback window
