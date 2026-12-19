# BTST feature brief

## Summary

| | |
|---|---|
| Command | `BTST` |
| Aliases | `BACK` |
| Name | Strategy backtester |
| Group | `analytics` |
| Owner | `@jaydenfung2` |
| Minimum role | `view` |
| Status | `building` |

## What it is for

Runs client-side quantitative portfolio backtests over historical daily closes with six allocation modes (`static_weights`, `equal_weight`, `inverse_vol`, `momentum_top_n`, `low_beta`, `ma_trend_filter`), configurable rebalance schedules (`monthly`, `quarterly`, `annual`, `none`), commission and slippage turnover drag, drawdown curves, monthly return grids, 70/30 in-sample versus out-of-sample statistics, and shared D1 strategy presets.

## Command line

- `BTST` — Interactive backtest runner with equity curve vs benchmark
- `BTST STATS` — Drawdown curve, monthly returns grid and IS/OOS comparison
- `BTST SAVED` — Create, load, rename and delete shared team strategies in D1
- `BTST mode=equal_weight freq=monthly` — Launch with preset mode and rebalance frequency
