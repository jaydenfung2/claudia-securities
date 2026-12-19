# ERN feature brief

## Summary

| | |
|---|---|
| Command | `ERN` |
| Aliases | `EARN` |
| Name | Earnings & forensics |
| Group | `analytics` |
| Owner | `@jaydenfung2` |
| Minimum role | `view` |
| Status | `building` |

## What it is for

Tracks quarterly EPS surprises, consensus forecasts, post-earnings price drift (T+1, T+5, T+20), daily earnings calendars, and accounting quality scorecards (Piotroski F-Score, Altman Z-Score, Beneish M-Score, Sloan accruals, FCF/NI conversion, and net share dilution) alongside shared quarter research notes persisted in D1.

## Command line

- `ERN` — Earnings history and notes (defaults to active ticker or calendar link)
- `ERN NVDA` — EPS surprise history, forecast table, post-earnings drift, and quarter notes for NVDA
- `ERN CAL` — Daily US earnings calendar (supports `date=YYYY-MM-DD`)
- `ERN NVDA QUAL` — Forensic quality scorecard for NVDA from SEC EDGAR financials and live quote
