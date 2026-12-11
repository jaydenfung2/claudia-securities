# 06 Feature contract

Draft v0.1, 10 Dec 2026

**Update, 11 Dec 2026 (doc 12).** Features still never call outside services from screen code. Outside data (market data and SEC) is fetched by the desktop app's native layer through the same shared API client, so a feature asks for `/api/market/...` or `/api/fundamentals/...` as before and the device answers. Provider keys are each person's own, kept in their keychain, and never appear in feature code. The server keeps only shared fund data and writes.

This is how every feature must behave and how to add one. The aim is that anyone can build a new feature in their own folder without touching the shell or another person's code, and that every feature feels like part of one terminal.

## How a feature works on the command line

Every feature follows these rules, whatever it does.

1. **It has one command.** Two to six letters, upper case, unique across the terminal (for example `NEWS`). Aliases are allowed but also must be unique.
2. **It says whether it takes a ticker.** `none`, `optional` or `required`. With `optional`, typing the command alone uses the active ticker of the window's link group, or shows a portfolio-wide view if there is none.
3. **Its default page is useful on its own.** Typing only the command opens the most used view, not a menu.
4. **Sub-pages are single words.** `RISK FACTORS`, `OPTS MSFT CHAIN`. Each sub-page is a tab in the window and its own file in `pages/`. An unknown sub-page opens the list of sub-pages.
5. **Options are `key=value`.** They have defaults, so a feature never requires an option. Unknown options are ignored with a one-line notice.
6. **It responds to the active ticker.** If it takes a ticker and sits in a link group, it reloads when the group's ticker changes.
7. **It has help.** `HELP <COMMAND>` or F1 shows a page generated from the manifest (description, ticker rule, sub-pages, options, examples).
8. **It fails quietly and clearly.** Bad input gives one line saying what the command takes, never a stack trace.
9. **It writes only through its API.** Writes go through `/api/<command>/*`, are checked for role and version, and are logged in the audit trail.

### Worked example

A made-up `HEDGE` feature that suggests hedges for a ticker.

| Typed | Opens |
|---|---|
| `HEDGE` | Hedge ideas for the whole book |
| `HEDGE LLY` | Hedge ideas for LLY |
| `HEDGE LLY PUTS` | Put-based hedges for LLY |
| `HEDGE LLY PUTS tenor=3M` | The same, for three-month expiries |
| `HEDGE XYZ` (unknown ticker) | Search results for XYZ |
| `HEDGE LLY FOO` | The list of HEDGE sub-pages |

## Folder

```
features/<group>/<command-lowercase>/
  manifest.ts       command, ticker rule, sub-pages, options, reads, writes, minRole, owner
  pages/            one React component per sub-page
  api.ts            routes mounted at /api/<command>/*
  migrations/       0001_<command>_*.sql, tables prefixed <command>_
  tests/            unit tests for api.ts and parsing of options
  README.md         the feature brief (from templates/feature-brief.md)
```

The group is `analytics`, `operations` or `reference`.

## What a feature may use

| May | May not |
|---|---|
| Components and hooks from `/shared` | Its own colours, fonts or global CSS |
| The shared API client | `fetch` to outside services from the browser |
| The shared price store | Its own price polling |
| Its own tables, prefixed with its command | Writing to another feature's tables |
| Shared tables listed in `reads` and `writes`, through core API routes | Raw SQL on core tables from its own code |
| Cloudflare secrets named in its manifest | Keys in code or in the browser |

## Shared data

If a feature needs data another feature or the core owns, it reads it through that owner's API. If it needs a change to a shared table, it opens a separate pull request against `core/` for the core owners to review.

## Steps to add a feature

1. Write the brief in `README.md` from the template and agree it with the team.
2. Check the command is free (`npm run commands` lists every claimed command).
3. Run `npm run new-feature -- <group> <COMMAND>` to create the folder from the template.
4. Add a CODEOWNERS line for the folder.
5. Build the default page first against local data, then sub-pages.
6. Open a pull request. CI and the preview link must pass before review.

## Definition of done

- The manifest passes CI (unique command, pages exist, reads and writes declared).
- Every page uses only `/shared` components and passes the look checks in 07.
- Loading, empty and error states exist for every page.
- `HELP <COMMAND>` shows correct examples.
- Every write route checks role and version and writes an audit row (shared middleware does this when used).
- Tests pass, and the owner has clicked through the preview.
