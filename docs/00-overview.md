# 00 Overview

Draft v0.1, 10 Dec 2026. Owned by Jayden. Ideas come from the project whiteboard "PM terminal on Cloudflare".

## What we are building

A Bloomberg-style portfolio management terminal for a small team. People drive it from a command bar. Typing a code such as `NEWS`, `RISK` or `OPTS MSFT CHAIN` opens that feature's page in a window. Each feature lives in its own folder with its own page, API routes and database tables, so different people can build different features at the same time without editing the same files.

The terminal reads and writes real fund data (positions, trades, log book, tasks). It is not a read-only dashboard.

## Goals

1. One command grammar for everything, with autocomplete and command history.
2. Real holdings and trades stored on the server, with every write stamped by the logged-in person and the time.
3. Several contributors working on separate features in parallel, with review before anything goes live.
4. Everything runs on free tiers (Cloudflare Workers Free plan, GitHub Free).
5. Nothing loads for anyone who has not signed in with their own personal login.

## Not in scope for now

- Agents running on a VM (parked).
- Live tick-by-tick prices. A shared one-minute refresh is the target.
- Placing orders with a broker. TRADE records trades in our own book only.
- Mobile layout.

## Decisions already made

| Topic | Decision |
|---|---|
| Hosting | Cloudflare Workers with static assets, one Worker as the API layer (decided 10 Dec 2026, replacing Pages) |
| Code | GitHub, deployed to Cloudflare on every merge to `main` |
| Storage | D1 (SQL) for fund data, R2 for files, KV for settings and layouts |
| Real data | Real holdings and trades live in D1. No fake portfolios |
| Tickers | One internal ID per security, searched from a `securities` table in D1 |
| Login | Personal login for every person. Nothing loads without it |
| Two people editing one record | First save wins, the second is rejected and asked to refresh |
| Time | All times shown in UK time. Stored as UTC underneath |
| Request budget | One shared price fetch for every window, cached in the Worker |
| Heavy maths | Python factor models run in GitHub Actions, results written to D1 |
| Agents on a VM | Parked |

## Still open

These are also on the whiteboard, where anyone can answer them.

| Question | Current guess |
|---|---|
| Which free price source does `/api/market` start with? | One provider first, more added later behind the same route |
| Does any page need live ticks? | No, a one-minute refresh is enough |
| Public or private repo? | Private, with reviews agreed by hand |
| Base currency of the fund | GBP (to confirm) |
| Cloudflare Access login or in-app usernames and passwords? | Cloudflare Access (see 04) |

## Document map

| Doc | Covers |
|---|---|
| 00 Overview | This page |
| 01 Architecture | Layers, Cloudflare services, data flow, limits |
| 02 Command system | Command grammar, registry, manifests, sub-pages, routing |
| 03 Data model | D1 tables, IDs, conflicts, migrations, backups |
| 04 Login and audit | Sign-in, roles, audit trail |
| 05 Market data and request budget | Price sources, the shared cache, staying under free limits |
| 06 Feature contract | How a feature behaves on the command line, its folder, manifest and review |
| 07 Look and window rules | Colours, type, windows, keys, states. Becomes `/shared/DESIGN.md` |
| 08 Python models | Factor models in GitHub Actions, inputs and outputs |
| 09 Dev workflow and deployment | Branches, previews, CI, migrations, release |
| templates/feature-brief.md | The brief every new feature starts from |

## Features

Features are not fixed yet. They will be generated later, each from a brief written with the template in `templates/feature-brief.md`. The codes on the whiteboard (NEWS, RISK, PMDESK, OPTS and so on) are examples only.

Every feature, whatever it does, follows the same rules.

- It is opened by typing its command in the command bar. There are no tabs or menus to click through.
- It belongs to one of three groups, analytics, operations or reference, which decides its folder.
- It may take a ticker, sub-pages and options, all declared in its manifest (see 02).
- It opens in a standard window with the shared title bar, sub-page tabs and status bar (see 07).
- It reads shared data only through the core API and owns its own tables (see 03 and 06).
- It has one named owner who reviews every change to its folder.

## Build order

1. Shell and login on Cloudflare Workers.
2. D1 core tables, securities search and `/api/portfolio`, then the first read-only feature.
3. `/api/market` with one free price source and the shared cache.
4. The first features that write (booking trades and log entries).
5. Remaining features, one at a time.
6. Python factor models in GitHub Actions, results saved to D1.
