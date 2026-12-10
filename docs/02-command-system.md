# 02 Command system

Draft v0.1, 10 Dec 2026

The command bar is the main way around the terminal. Every page is reached by typing a command, and every feature declares its commands in a manifest that the shell reads at build time.

## Grammar

```
COMMAND [TICKER] [SUBPAGE] [key=value ...]
```

| Part | Required | Example | Meaning |
|---|---|---|---|
| Command | Yes | `OPTS` | Picks the feature |
| Ticker | No | `MSFT`, `NASDAQ:MSFT` | A security, searched in the `securities` table |
| Sub-page | No | `CHAIN` | A page inside the feature |
| Options | No | `exp=Jan27` | Extra settings passed to the page |

More examples. The feature names here are placeholders, since the real features are not decided yet.

```
NEWS                  opens News for the active ticker, or the general feed
BOOK                  opens the book
MSFT                  sets the active ticker, linked windows follow it
OPTS MSFT CHAIN       opens the options chain for MSFT
RISK FACTORS          opens the factors sub-page of Risk
HELP OPTS             opens the help page for OPTS
```

## Parsing rules

1. Input is case-insensitive and stored upper case.
2. The first word is checked against the command registry. If it is a command, parsing goes on with the remaining words.
3. If the first word is not a command, it is looked up as a ticker. A match sets the active ticker. No match opens search results.
4. The next word is a ticker if the manifest accepts a ticker and the word matches a security. Otherwise it is tried as a sub-page.
5. Words containing `=` are options.
6. An unknown sub-page opens the feature's menu of sub-pages instead of an error.
7. A ticker the manifest does not accept shows one line explaining what the command takes.

## Command registry

The registry is built at build time from every `manifest.ts` under `features/`. Nothing in the shell lists features by hand, so adding a feature never touches shell code.

CI fails the build if
- two manifests claim the same command or alias,
- a command is on the reserved list (`HELP`, `GO`, `MENU`, `LAYOUT`, `LOGOUT`, `SET`) and is not a shell command,
- a manifest names a page file that does not exist.

Personal aliases (for example `P` for `PMDESK`) are stored per user in KV and can never override a real command.

## Manifest

```ts
// features/operations/opts/manifest.ts
export default defineFeature({
  command: "OPTS",
  aliases: [],
  title: "Options",
  group: "operations",
  owner: "@github-handle",
  ticker: "optional",            // "none" | "optional" | "required"
  subpages: {
    "":      { title: "Overview", page: () => import("./pages/Overview") },
    CHAIN:   { title: "Chain",    page: () => import("./pages/Chain") },
    SKEW:    { title: "Skew",     page: () => import("./pages/Skew") },
  },
  options: { exp: "string" },
  api: "./api",                  // mounted at /api/opts/*
  reads: ["positions", "securities", "market"],
  writes: [],
  minRole: "view",
});
```

The `reads` and `writes` lists are enforced by the API layer. A feature can only touch its own tables (named with its prefix, such as `opts_`) plus the shared tables it lists.

## URLs

Every window state is a URL, so the back button, bookmarks and shared links all work.

```
/opts                      OPTS
/opts/MSFT                 OPTS MSFT
/opts/MSFT/chain           OPTS MSFT CHAIN
/opts/MSFT/chain?exp=Jan27 OPTS MSFT CHAIN exp=Jan27
```

Tickers in URLs use the internal security ID's display symbol. The page resolves it to the internal ID on load.

## Active ticker and link groups

- Each window belongs to a link group (a colour) or to none.
- Typing a ticker on its own sets the active ticker for the focused window's group.
- Every window in that group reloads for the new ticker if its manifest accepts one.
- A command typed without a ticker uses the active ticker of the focused group.

## Autocomplete and history

- Autocomplete reads every manifest, so it suggests commands, then tickers, then sub-pages as you type.
- Ticker suggestions come from `/api/securities/search`, debounced to one request every 250 ms.
- The last 200 commands are kept per user in KV. Up and down arrows move through them.

## Keys

| Key | Action |
|---|---|
| Any letter | Focuses the command bar |
| Enter | Runs the command |
| Tab | Accepts the suggestion |
| Esc | Closes the focused window |
| Ctrl+1 to 9 | Switches windows |
| F1 | Help for the current page |
