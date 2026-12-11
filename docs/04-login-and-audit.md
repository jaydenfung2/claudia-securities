# 04 Login and audit

Draft v0.2, 10 Dec 2026. Replaces v0.1. Login is Cloudflare Access only, as Jayden decided on 10 Dec. There is no in-app password or email login.

Every person has their own login and must sign in before anything loads. Every write records who made it and when.

## Does a proper login need Cloudflare?

Yes. Cloudflare Access runs at Cloudflare's edge, in front of the Worker, so there is nothing to switch on locally. Real sign-in can only be tried once the Worker is deployed to Cloudflare.

Until then the local dev mode stays as it is. It is not a login. It only works on localhost, it signs everyone in as the seeded admin (or whichever email `DEV_USER_EMAIL` names), and the Worker refuses it on any other address. Most of the remaining login work can still be built and tested locally (see "What can be built before the deploy").

## How it works

1. A person opens the terminal, in a browser or the desktop app.
2. Before anything from our site loads, Cloudflare shows its sign-in page and asks for their email.
3. If the email is on the allow list, Cloudflare emails a six-digit code. Anyone else never gets a code.
4. Once the code is entered, Cloudflare sets a sign-in cookie for our site and lets the request through.
5. On every request Cloudflare adds a signed token (`Cf-Access-Jwt-Assertion`).
6. The API checks the token's signature against our Access team's public keys, checks it was issued for our app, then looks the email up in `users`.
7. An email that is not in `users`, or is marked inactive, gets 403.

This is already built in `worker/auth/access.ts` and `worker/auth/middleware.ts`, with tests that sign fake tokens. What is missing is the Cloudflare side and a few small pieces in the shell (see "Code changes").

## Cost

Nothing, for this group.

| Item | Cost |
|---|---|
| Cloudflare account and Workers free plan | Free |
| Zero Trust free plan, which includes Access | Free for up to 50 users |
| Sign-in code emails | Sent by Cloudflare at no charge. We send no email ourselves |
| Web address | Free `*.workers.dev` address. A custom domain is optional and not needed |

Cloudflare may ask for payment details when the Zero Trust free plan is activated. The free plan is not charged.

A seat is used when a person signs in. Only emails on the allow list can sign in, so strangers cannot use up seats.

## Setup steps for Jayden

These need the account owner and cannot be done from code. Claude can walk through each one live in the Claude browser pane if wanted. Steps 1 to 3 can be done any time. Step 4 needs the first deploy, which doc 09 covers.

1. Sign up for a Cloudflare account at dash.cloudflare.com with your own email. Turn on two-factor sign-in for the account, because this account controls who gets into the fund's data.
2. In the dashboard open Zero Trust, choose a team name (for example `claudia`) and pick the Free plan. The team name becomes `claudia.cloudflareaccess.com` and is shown on the sign-in page.
3. Under Integrations, Identity providers, choose Add new identity provider and pick One-time PIN. New accounts since June 2026 only get the Cloudflare identity provider, which lets in Cloudflare account members only, so the email code must be added by hand. Google sign-in can be added later, but see "Inside the desktop app".
4. For the first deploy, create the D1 database `pm-prod` and the R2 bucket `pm-desktop`, then deploy the Worker once (doc 09). This gives the address `pm-terminal.<your-subdomain>.workers.dev`.
5. In Zero Trust, Access, Policies, create a policy called `Terminal users`, action Allow, rule "Emails" with each person's email. This is the allow list.
6. Add the main Access application under Access, Applications, Add, Self-hosted. The domain is the Worker's address with no path. Attach the `Terminal users` policy. Set the session length (see decisions). Save, then copy the **Application Audience (AUD) tag** from the application's overview.
7. Add a second self-hosted application for the same address with the paths `desktop/update/*` and `desktop/files/*`, with one policy, action Bypass, include Everyone. This lets installed apps check for and download updates without signing in. Update files hold no data and no keys. The download page at `/desktop/download` stays behind the login.
8. Send Claude the team domain (`claudia.cloudflareaccess.com`) and the AUD tag. Neither is secret. They go into `wrangler.jsonc` as `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`.
9. Repeat steps 6 and 7 for the preview Worker `pm-terminal-preview`. It gets its own AUD tag, so a preview token can never be used against production.

Use a self-hosted application on the hostname, not the newer one-click "Protect this Worker" button. The one-click option cannot bypass a single path for updates, and it does not allow WebSockets, which live prices may need later.

## Inside the desktop app

The app window loads the terminal's address. Cloudflare's sign-in page appears inside the app window, the person enters the emailed code, and Cloudflare sets its cookie there, just as in a browser.

- The app already allows `*.cloudflareaccess.com` in its window (`desktop/src-tauri/src/lib.rs`, `allow_navigation`). No app update is needed for login.
- The emailed code is the only sign-in method in the app. Google blocks its sign-in inside embedded app windows, so Google stays off unless we later move app sign-in to the system browser (doc 10, Option B).
- The sign-in cookie is kept by the app window between restarts, so people sign in again only when the session runs out. This needs checking on the first real install on Mac and Windows.

### When the session runs out

Today, once the cookie expires, Cloudflare answers the next API call with a redirect to its sign-in page. The browser blocks that cross-site redirect, and `shared/api/client.ts` reports it as "You're offline". That is wrong and has to change before go-live.

The fix is for the API client to ask not to follow redirects. A redirect then shows up as a "signed out" answer instead of a network failure. The shell shows "Your session has ended. Sign in again." with one button that reloads the page, which brings up Cloudflare's sign-in. Nothing unsaved is lost silently, because writes are blocked and the message says so.

### Signing out

A `SIGNOUT` command, and a Sign out item in the user menu, send the window to `/cdn-cgi/access/logout`. Cloudflare clears the cookie and shows its signed-out page.

## Users and roles

Two lists decide who gets in.

| List | Lives in | Decides | Who edits |
|---|---|---|---|
| Access allow list (`Terminal users` policy) | Cloudflare | Who can sign in at all | Jayden, in the Zero Trust dashboard |
| `users` table | D1 | Name, initials, role, active | An admin, in the terminal's Users page |

A person needs to be on both. Keeping two lists is a small chore for a group this size, and it means a bug in our code can never let a stranger past the sign-in page.

### Adding a person

1. Add their email to `Terminal users` in Zero Trust.
2. In the terminal, open `USERS`, Add, and enter email, name, initials and role.
3. Tell them the address, or send them the app download link.

### Removing a person

1. In `USERS`, mark them inactive. This takes effect on their next request, because every request checks `users`.
2. Remove their email from `Terminal users`.
3. In Zero Trust, Users, revoke their sessions so the cookie stops working at once.

People are never deleted from `users`, because their trades and audit entries point to them.

### The first admin

A one-off command adds Jayden to `pm-prod` as admin after the first deploy (`npm run db:seed:prod`). After that every user change goes through `USERS`.

### Later, optional

The Worker could edit the Cloudflare allow list itself through the Cloudflare API, so adding a person is one step. That would put a Cloudflare token able to change who gets in inside the Worker. It is not worth that risk for a handful of people, so it stays manual.

## Code changes

All small. They follow the plan, delegate, review process, with Sonnet subagents doing the coding.

| # | Change | Where |
|---|---|---|
| 1 | Treat a redirect from the API as "signed out", not offline. Session ended banner with a sign-in button | `shared/api/client.ts`, shell |
| 2 | `SIGNOUT` command and user menu item | shell |
| 3 | `USERS` admin page. List, add, change role, deactivate, reactivate. Admin only, every change written to the audit log. An admin cannot remove their own admin role, so there is always one admin | `features/users`, `worker` routes |
| 4 | `db:seed:prod` and `db:seed:preview` add the first admin to the hosted databases | `package.json` |
| 5 | The Worker answers 503 "Login not configured" while `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` still hold placeholders, and the deploy workflow fails if they do | `worker/auth/access.ts`, CI |
| 6 | Update doc 10 so only `/desktop/update/*` and `/desktop/files/*` bypass login, not all of `/desktop/*` | docs |
| 7 | Deploy workflow, `main` to production and `experimental` to the experimental Worker | `.github/workflows/deploy.yml` |

Token checking stays on our own `jose` code. Cloudflare's newer `ctx.access` helper only works with the one-click Worker protection, which we are not using.

## What can be built before the deploy

| Can do now | Needs Cloudflare |
|---|---|
| Changes 1 to 7, with unit tests | Signing in with a real emailed code |
| Session ended handling, tested by faking a redirect answer | Checking real tokens from our team's keys |
| `USERS` page, tested locally by switching `DEV_USER_EMAIL` between view, trade and admin users | Cookie kept across app restarts on Mac and Windows |
| Token checking, already tested with locally signed tokens | The update bypass path |

## First deploy checklist

Run these in order once steps 1 to 9 are done. Claude will run the API checks with Jayden watching.

1. Opening the address in a private browser window shows Cloudflare's sign-in page, with nothing from our site loaded first.
2. An email not on the list gets no code.
3. Jayden signs in with an emailed code, the terminal opens, and the user menu shows Jayden as admin.
4. `/api/me` without a sign-in returns the sign-in redirect, never data.
5. A request with a made-up `Cf-Access-Jwt-Assertion` header straight to the Worker gets 401.
6. A second test person on the list but not in `users` signs in and gets "You do not have access to this terminal".
7. Add that person in `USERS` as view. They can read but booking a trade is refused.
8. Mark them inactive. Their next action is refused.
9. Sign out works and the next visit asks for a code again.
10. In the desktop app, sign in, quit, reopen. It opens without asking again.
11. `/desktop/update/...` and `/desktop/files/...` answer without a sign-in, and `/desktop/download` asks for one.
12. Shorten the session to 15 minutes for one test, let it run out, and check the session ended banner appears instead of "offline".

## Decisions for Jayden

1. Session length, meaning how often people type a new code. Recommended 7 days. Shorter is safer, longer is easier. Cloudflare allows anything from 15 minutes to a month.
2. Team name for the sign-in page, for example `claudia`.
3. Whether to stay on the free `workers.dev` address or buy a domain later. Recommended `workers.dev` for now. Moving later only means adding the new address to the two Access applications.
4. Whether Claude walks through setup steps 1 to 9 with you live in the Claude browser pane, or you do them from this doc.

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
- The Cloudflare API token used by GitHub Actions lives in GitHub secrets, scoped to D1, Workers and R2 for this account only.
- Pull requests from forks get no secrets.

## Sources checked on 10 Dec 2026

- Cloudflare Zero Trust plans, free for up to 50 users, https://www.cloudflare.com/plans/sase-zero-trust/
- Cloudflare Access for Workers, one-click protection and its limits, https://developers.cloudflare.com/workers/configuration/cloudflare-access/
- Workers Access changelog, 14 Aug 2026, https://developers.cloudflare.com/changelog/post/2026-08-14-workers-access/
- Zero Trust getting started FAQ, team name and seats, https://developers.cloudflare.com/cloudflare-one/faq/getting-started-faq/
