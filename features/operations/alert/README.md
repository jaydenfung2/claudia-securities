# ALERT feature brief

## Summary

| | |
|---|---|
| Command | `ALERT` |
| Aliases | `ALRT` |
| Name | Alerts & triggers |
| Group | `operations` |
| Owner | `@jaydenfung2` |
| Minimum role | `view` |
| Status | `building` |

## What it is for

Manages price, daily move, 52-week range, filing, and portfolio risk alert rules stored in D1 with cooldown deduplication and an auditable triggered event log.

## Command line

- `ALERT` - Active alert rules, creation form, and live evaluation
- `ALERT NVDA` - Rules filtered to NVDA
- `ALERT LOG` - Triggered alert history with unacknowledged filter and acknowledgement
