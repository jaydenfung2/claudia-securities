# THESIS feature brief

## Summary

| | |
|---|---|
| Command | `THESIS` |
| Aliases | `MEMO` |
| Name | Thesis & catalysts |
| Group | `analytics` |
| Owner | `@jaydenfung2` |
| Minimum role | `view` |
| Status | `building` |

## What it is for

Stores structured per-ticker investment memos (stance, conviction 1-5, target price, bull/base/bear cases, variant perception, key risks, kill criteria) with an auto-captured live price snapshot so return since thesis entry updates live. Also tracks dated catalysts with deep links to `SEC` and `POLY`, and provides a filterable, CSV-exportable IC log.

## Command line

- `THESIS` — Summary list of all investment memos
- `THESIS NVDA` — Structured memo editor for NVDA with live price diff
- `THESIS CAT` — Dated catalyst tracker (upcoming, hit, missed, cancelled)
- `THESIS IC stance=long` — Fund-wide IC log filtered by stance and conviction
