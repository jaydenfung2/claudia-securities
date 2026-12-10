# 08 Python models

Draft v0.1, 10 Dec 2026

Multi-factor models and any other heavy maths run in Python, outside Cloudflare. The free Workers plan allows about 10 ms of CPU per request, far too little to fit a model.

## Where they run

| Option | Use for | For | Against |
|---|---|---|---|
| **GitHub Actions on a schedule (recommended)** | Nightly factor fits, risk, exposures | Full Python with numpy, pandas, statsmodels, scikit-learn. No server to run | About 2,000 free minutes a month on a private repo. Results are only as fresh as the last run |
| GitHub Actions on demand | A rerun after a big trade | Same code, started from the terminal through the GitHub API | Takes a minute or two to start |
| Pyodide in the browser (later) | Quick what-ifs on screen | Instant, no server | Slow first load, limited packages, uses the person's laptop |

## Folder

```
models/
  pyproject.toml        pinned dependencies
  common/
    d1.py               read and write D1 through the Cloudflare API
    data.py             load positions, prices and FX into pandas
    calendar.py         UK trading days
  factors/
    model.py            fit and score
    run.py              entry point for the job
  tests/
  README.md             each model, its inputs, outputs and owner
```

`/models` has its own CODEOWNERS entry.

## A nightly run

1. A GitHub Actions workflow starts at 22:30 UK on trading days (cron is in UTC, so it shifts by an hour across GMT and BST, or the job checks UK time itself).
2. It reads positions, `prices_daily` and `fx_daily` from D1.
3. It fits or updates the factor model and scores the current book.
4. It writes results to `model_` tables in one batch, each row tagged with `run_id`.
5. It writes one row to `model_runs` with status, timings and the git commit.
6. A failed run writes a failed status, which the terminal shows in the status bar, and leaves the previous results in place.

## Output tables

| Table | Holds |
|---|---|
| `model_runs` | run_id, model, started_at, finished_at, status, git_sha, message |
| `model_factor_returns` | run_id, date, factor, return |
| `model_exposures` | run_id, portfolio_id, security_id, factor, exposure |
| `model_risk` | run_id, portfolio_id, measure (vol, VaR, tracking error), value |

Features read these through a core route (`/api/models/latest?model=factors`), always the latest successful run.

## Rules

- Models never write to core tables (positions, trades). They only write `model_` tables.
- Every result row carries the `run_id`, so any number on screen can be traced to the code that made it.
- Inputs that come from outside data (factor returns from a public source, for example) are cached in D1 or R2 so a rerun gives the same answer.
- Dependencies are pinned, and a test with a small fixed dataset runs in CI on every pull request touching `/models`.

## Minutes budget

A nightly run of about 5 minutes on 22 trading days uses about 110 minutes a month, plus CI tests. That is well inside 2,000 free minutes. A public repo would have unlimited minutes, which is one input to the open question on repo visibility.
