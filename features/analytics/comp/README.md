# COMP feature brief

## Summary

| | |
|---|---|
| Command | `COMP` |
| Aliases | `PEERS` |
| Name | Peer comps & relative valuation |
| Group | `analytics` |
| Owner | `@jaydenfung2` |
| Minimum role | `view` |
| Status | `building` |

## What it is for

Builds side-by-side equity comparable tables (Market Cap, EV, P/E, EV/Sales, EV/EBIT, P/B, margins, YoY growth, FCF yield) directly from SEC EDGAR financials and live quotes, with peer mean/median benchmarks, scatter charts, and shared D1 peer groups.

## Command line

- `COMP` — Peer comps table for the selected or preset group
- `COMP NVDA peers=AMD,AVGO,QCOM,INTC` — Ad-hoc comps anchored on NVDA
- `COMP CHART` — Valuation vs growth/margin comparison chart
- `COMP GROUPS` — Create, edit and delete shared team peer groups in D1
