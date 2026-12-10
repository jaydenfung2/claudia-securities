# <COMMAND> feature brief

Copy this file to `features/<group>/<command>/README.md` and fill it in before writing code. Keep it short. Delete the guidance in italics.

## Summary

| | |
|---|---|
| Command | *e.g. HEDGE* |
| Aliases | *optional* |
| Name | *e.g. Hedge ideas* |
| Group | *analytics, operations or reference* |
| Owner | *GitHub handle* |
| Minimum role | *view, trade or admin* |
| Status | *idea, agreed, building, live* |

## What it is for

*Two or three sentences. Who uses it, when, and what decision it helps them make.*

## Command line

| Part | Rule |
|---|---|
| Ticker | *none, optional or required. What happens with no ticker* |
| Default page | *What typing the command alone shows* |

| Sub-page | Shows |
|---|---|
| *(default)* | |
| *e.g. PUTS* | |

| Option | Values | Default |
|---|---|---|
| *e.g. tenor* | *1M, 3M, 6M* | *3M* |

Examples

```
COMMAND
COMMAND TICKER
COMMAND TICKER SUBPAGE key=value
```

## Data

| Reads | From |
|---|---|
| *positions* | */api/portfolio* |

| Writes | Table | Who can |
|---|---|---|
| | | |

| Own tables | Purpose |
|---|---|
| *<command>_...* | |

| Outside data | Route | Refresh |
|---|---|---|
| | | |

## Calculations

*Any maths the feature does, and where it runs (browser, Worker, or Python in GitHub Actions). Anything heavier than a few milliseconds does not run in the Worker.*

## Screens

*A sketch or a short description of the default page and each sub-page. What is in the table columns, what the chart shows.*

## Edge cases

*Unknown ticker, no positions, market closed, stale prices, two people editing.*

## Out of scope

*What this feature will not do, so it does not grow into another feature.*

## Open questions

*Anything still to decide.*
