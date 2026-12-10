# 04 Login and audit

Draft v0.1, 10 Dec 2026

Every person has their own login and must sign in before anything loads. Every write records who made it and when.

## Recommended approach, Cloudflare Access

Cloudflare Access sits in front of the whole site, including previews and `/api/*`.

1. A person opens the terminal.
2. Access asks them to sign in with their own email, using a one-time code or Google sign-in.
3. Only emails on the allow list get through. Nothing from the site loads before this.
4. Access adds a signed token (`Cf-Access-Jwt-Assertion`) to every request.
5. The API verifies the token's signature against our Access team's public keys on every request, then looks the email up in `users`.
6. An email that is not in `users`, or is marked inactive, gets 403.

| For | Against |
|---|---|
| No passwords stored anywhere in our system | Login screen is Cloudflare's, not ours |
| Free for up to 50 users | Adding a person means editing the Access allow list and the `users` table |
| Covers static pages as well as the API | |
| Supports two-factor sign-in through Google | |

### The alternative, usernames and passwords in the app

If we ever need our own login screen, passwords are hashed with a slow, salted hash (Argon2id or PBKDF2 with a high iteration count via Web Crypto), never encrypted, so a database leak cannot reveal them. Sessions would be signed, HTTP-only, secure cookies. This adds password resets, lockouts and more code to maintain, so it stays the fallback.

## Roles

| Role | Can |
|---|---|
| view | Open every page and read data |
| trade | Everything in view, plus book trades, write log entries, tasks and research |
| admin | Everything in trade, plus edit users, securities, corporate actions and shared reference data |

Each manifest sets a `minRole`, and each API route checks the role again on the server. The browser hiding a button is never the only check.

## Who made a change

The browser never says who made a trade. The API takes the user from the verified login and writes it into `created_by` and the audit log. A request that tries to set `created_by` itself is rejected.

## Audit log

Every write through the API adds a row to `audit_log` in the same D1 batch as the change, so either both are saved or neither is.

| Column | Type | Notes |
|---|---|---|
| audit_id | INTEGER PK | |
| at | TEXT | UTC, shown in UK time |
| user_id | TEXT | |
| feature | TEXT | e.g. `trade` |
| action | TEXT | create, update, cancel |
| table_name | TEXT | |
| record_id | TEXT | |
| before | TEXT | JSON of the old row |
| after | TEXT | JSON of the new row |
| request_id | TEXT | Cloudflare ray ID |

The audit log cannot be edited or deleted through the API. Admins get a read-only view of it in the terminal.

## Secrets

- Price, news and other API keys live in Cloudflare secrets only, never in the repo or the browser.
- The Cloudflare API token used by GitHub Actions lives in GitHub secrets, scoped to D1 and Workers for this account only.
- Pull requests from forks get no secrets.

## Setup steps that need Jayden

These need an account owner and cannot be done from code.

1. Create the Cloudflare account and the Worker (`pm-terminal`) connected to the GitHub repo through Workers Builds.
2. Set up Cloudflare Access (Zero Trust) and add each person's email.
3. Create the D1 databases (`pm-prod`, `pm-preview`), the R2 bucket and the KV namespace.
4. Create the Cloudflare API token and save it as a GitHub secret.
