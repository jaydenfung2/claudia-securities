# HEDGE feature brief

## Summary

| | |
|---|---|
| Command | `HEDGE` |
| Aliases | `HDG` |
| Name | Hedge analytics, correlation & payoff modeling |
| Group | `analytics` |
| Owner | `@jaydenfung2` |
| Minimum role | `view` |
| Status | `building` |

## What it is for

Helps analysts and PMs size index, sector, pair, and options-based hedges for a single equity or the entire portfolio using realized return betas, pairwise correlation matrices, downside stress tests, and Black-Scholes put/collar payoff modeling, with shared saved scenarios in D1.

## Command line

- `HEDGE` — Portfolio-level beta, recommended SPY hedge notional, and saved team hedge scenarios
- `HEDGE NVDA bench=SMH days=252` — Rolling beta, R², vol, hedge ratio & stress test for NVDA vs SMH
- `HEDGE CORR` / `HEDGE NVDA CORR` — Pairwise daily-return correlation matrix across book or custom basket
- `HEDGE NVDA PAYOFF` — Interactive Black-Scholes Protective Put, Collar, Put Spread, and Pair payoff chart
