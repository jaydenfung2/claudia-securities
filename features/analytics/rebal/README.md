# REBAL feature brief

## Summary

| | |
|---|---|
| Command | `REBAL` |
| Aliases | `ALLOC` |
| Name | Rebalancer & optimizer |
| Group | `analytics` |
| Owner | `@jaydenfung2` |
| Minimum role | `view` |
| Status | `building` |

## What it is for

Tracks live portfolio drift against saved D1 target models with suggested GBP and share rebalance deltas, optimizes portfolios across Minimum Variance, Maximum Sharpe, Risk Parity and Black-Litterman with an interactive efficient frontier, and reports FIFO/LIFO/HIFO tax lots with 30-day wash-sale alerts.

## Command line

- `REBAL` — Live drift table vs saved target models and model CRUD
- `REBAL OPT` — Portfolio optimizer with efficient frontier chart
- `REBAL TAX method=LIFO` — Tax-lot accounting (FIFO, LIFO, HIFO) and wash-sale detection
