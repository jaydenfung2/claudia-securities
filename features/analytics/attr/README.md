# ATTR feature brief

## Summary

| | |
|---|---|
| Command | `ATTR` |
| Aliases | `PERF` |
| Name | Performance & attribution |
| Group | `analytics` |
| Owner | `@jaydenfung2` |
| Minimum role | `view` |
| Status | `building` |

## What it is for

Computes time-weighted return (TWR), money-weighted return (XIRR), underwater drawdowns, rolling volatility and Sharpe ratios, monthly return matrices, Brinson-Hood-Beebower (BHB) attribution, and gross/net/long/short portfolio exposure from booked trades, live positions, and market history. Custom benchmark definitions and sector tag maps are stored in D1 (`attr_benchmarks`) with optimistic versioning and audit logging.

## Command line

- `ATTR` — Performance summary, cumulative curve vs benchmark, drawdown chart, and monthly returns matrix
- `ATTR bench=SPY` — Summary compared against a specific benchmark ticker or saved benchmark name
- `ATTR BRINS` — Brinson-Hood-Beebower allocation, selection, and interaction attribution plus benchmark CRUD
- `ATTR EXPOS` — Gross, net, long, and short exposure breakdown and timeline
