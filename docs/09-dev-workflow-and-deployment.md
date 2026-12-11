# 09 Dev workflow and deployment

Draft v0.1, 10 Dec 2026

**Update, 11 Dec 2026 (doc 12).** The weekly directory import and `.github/workflows/directory-refresh.yml` are removed. Each device builds its own ticker directory. Migration `0008_retire_server_market_data.sql` drops the `security_directory` tables and `provider_usage`. The `MARKET_CACHE` bucket and the `TWELVE_DATA_*` and `SEC_*` Worker settings are no longer used (the Cloudflare bucket and secrets are left in place, unused). Experimental is a beta app on the preview server, and the browser website is retired, so a deployed page shows a notice to install the app. `npm run dev` in a browser still works for local development, with a dev proxy for outside sources.

All code lives in one GitHub repo. Cloudflare deploys `main` to production and every pull request to its own preview link. Data never goes in the repo.

## Branches and pull requests

- `main` is always deployable and is what production runs.
- Each piece of work happens on a short-lived branch named `feature/<command>-<what>`, `core/<what>`, `models/<what>` or `fix/<what>`.
- Every change reaches `main` through a pull request. No direct pushes.
- A pull request touches one feature, or core, or models, not several. Changes to `core/` go in their own pull request.
- Squash merge, so `main` has one commit per pull request.

## Ownership and review

`CODEOWNERS` names an owner for each folder.

```
/shell/                        @jaydenfung2
/core/                         @jaydenfung2
/shared/                       @jaydenfung2
/models/                       @owner-handle
/features/analytics/<x>/       @owner-handle
```

Every pull request needs one approving review from an owner of what it changes, plus passing CI. On GitHub Free with a private repo, branch protection and required CODEOWNERS reviews are not enforced, so the team agrees to follow this by hand. Making the repo public (code only, never data or keys) would let GitHub enforce it. This is still an open question.

## CI checks on every pull request

| Check | Fails when |
|---|---|
| Types | TypeScript errors |
| Lint | Lint errors, or a feature imports from another feature's folder |
| Tests | Any unit test fails |
| Manifests | Duplicate command or alias, reserved word, missing page file, undeclared table use |
| Migrations | A migration fails on a fresh local D1, drops or renames a column, or uses another feature's prefix |
| Secrets | A key or token pattern appears in the diff |
| Models | Python tests fail (only when `/models` changes) |

## Preview links

- The `experimental` branch deploys to the experimental Worker (`pm-terminal-preview`) through `.github/workflows/deploy.yml`. Changes go there first when we want to try them before main.
- Previews sit behind the same Cloudflare Access login as production.
- Previews use the `pm-preview` database, refreshed nightly from a copy of production, so reviewers see real-looking data but nothing they do touches live trades.
- Migrations in a pull request are applied to `pm-preview` by a workflow, so the preview runs the new tables.

## Local development

1. Clone the repo and run `npm install`.
2. `npm run db:pull` downloads the latest preview copy into a local D1 file (needs a personal Cloudflare API token with read access to `pm-preview`).
3. `npm run dev` runs the shell, features and API locally through Wrangler, with Access switched off and a local user picked from `users`.
4. The local database file is git-ignored and must never be committed.

## Releasing

1. A pull request is approved and CI is green.
2. It is squash merged to `main`.
3. `.github/workflows/deploy.yml` tests, applies new migrations to `pm-prod`, then builds and deploys `main` to production, in a few minutes. It uses the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` GitHub secrets and is skipped until they exist. It also refuses to deploy while `wrangler.jsonc` still holds placeholder ids (`npm run deploy:check`).
4. Migrations run before the new code serves traffic. We use GitHub Actions instead of Cloudflare Workers Builds because the repo uses SHA-256 git objects, which most Git integrations cannot fetch.
5. Because migrations only add, the old code keeps working against the new schema.

## Rolling back

- Code goes back by redeploying an earlier deployment in the Cloudflare dashboard, or reverting the commit.
- Data goes back with D1 point-in-time restore (7 days on the free plan) or the weekly R2 export.

## Scheduled jobs

| Job | When | Runs in |
|---|---|---|
| Price snapshot at UK close | 16:40 UK | Cron Trigger |
| Nightly preview copy | 02:00 UK | GitHub Actions |
| Python factor models | 22:30 UK on trading days | GitHub Actions |
| Weekly D1 export to R2 | Sunday 03:00 UK | GitHub Actions |

## Repo hygiene

- `README.md` at the root explains how to run locally in under five steps.
- `CONTRIBUTING.md` links to 06 and the feature brief template.
- `.gitignore` covers local D1 files, `.dev.vars`, `.env` and exports.
- Secrets live only in Cloudflare secrets and GitHub secrets.

## When we first deploy to Cloudflare (note, 10 Dec 2026)

- Add the first admin with `npm run db:seed:prod` (and `npm run db:seed:preview`).
- The US ticker directory is no longer loaded into the hosted database. Each device builds its own (doc 12).
