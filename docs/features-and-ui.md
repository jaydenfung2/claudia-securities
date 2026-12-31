# Features, commands, and UI rules

## Command system

Every page opens from the command bar using `COMMAND [TICKER] [SUBPAGE] [key=value ...]`. Input is case-insensitive and normalized to upper case (`shell/commands/parse.ts`).

1. If the first word matches a registered command or alias, parsing continues with the remaining words.
2. Otherwise, the first word is looked up as a ticker. A match updates the active ticker for the focused window's link group; a miss opens search results.
3. The next word is a ticker if the manifest accepts one and a security matches, else it is checked as a sub-page.
4. Words containing `=` parse as options. Unknown options are ignored with a one-line notice.
5. An unknown sub-page opens the feature's sub-page menu.

Reserved shell words (`shell/commands/reserved.ts`) are `HELP`, `GO`, `MENU`, `LAYOUT`, `LOGOUT`, `SET`, `REFRESH`, `CLEAR`, and `CLR`. Features also cannot claim `KEYS` (the `HELP KEYS` topic). `LAYOUT` reserves subcommands `SAVE`, `DELETE`, and `RESET`.

Window state maps to URLs as `/<cmd>/<TICKER>/<subpage>?k=v`. Windows may belong to one of four link groups (`link1` to `link4`) or none. Setting a ticker updates every linked window whose manifest accepts a ticker.

## Feature contract

Every feature lives in `features/<group>/<cmd-lowercase>/`, where `<group>` is `analytics`, `operations`, or `reference`.

- `manifest.ts` exports `defineFeature(...)` with command, aliases, title, description, group, owner, ticker rule (`"none" | "optional" | "required"`), subpages, options, examples, reads, writes, and `minRole`.
- `pages/` holds one React component per sub-page receiving `FeaturePageProps` (`ticker`, `subpage`, `options`).
- `api.ts` (optional) exports a Hono sub-app mounted under `/api/<cmd>/*` in `worker/index.ts`.
- `migrations/` (optional) holds numbered SQL files creating `<cmd>_*` tables.
- `tests/` (optional) holds unit and API tests.

`shell/commands/registry.ts` loads every manifest at build time via `import.meta.glob`, and `shell/commands/manifests.check.test.ts` fails if commands or aliases collide, use reserved words, miss default sub-page `""`, mismatch folder group, or fail to export a default component. `HELP <COMMAND>` is generated from the manifest.

Rules for feature code:

- Use `@shared/ui` components and `@shared/api/client`. Do not call external `fetch` from screen code.
- Route external links through `openExternalUrl()` from `@shared/platform`, never raw `target="_blank"`.
- Use theme tokens only; never write colour literals outside `shared/theme/`.
- Read shared data through core API routes rather than raw SQL on core tables inside feature `api.ts`.
- Attach listeners to the window element's `ownerDocument` instead of global `window` or `document` so pages stay ready for OS pop-out windows.
- Support window sizes down to 240 by 160 px with scrolling tables and resizing charts.

Checklist for adding a feature:

1. Create `features/<group>/<cmd>/manifest.ts` and `pages/`.
2. If the feature has `api.ts`, import and mount it in `featureMounts` in `worker/index.ts`.
3. If the feature has `migrations/*.sql`, append its key to `LOCKED_KEYS` in `scripts/gather-migrations.mjs`.
4. Add `/features/<group>/<cmd>/` to `CODEOWNERS`.
5. If adding a new external source, wire 4-way parity (`native.rs`, `vite.config.ts`, `shared/platform/index.ts`, `shared/devicedata/platformFetch.ts`) and add a probe in `scripts/verify-live-sources.mjs`.
6. Add a Command Bar smoke check (and a D1 write and delete round-trip if stateful) in `scripts/verify-e2e.mjs`.

## Feature catalog

`HELP` and `MENU` share four ordered display categories (`DISPLAY_CATEGORIES` in `shared/feature/defineFeature.ts`, resolved via `displayCategoryOf(manifest)`):

- **Portfolio**: `PORT`, `BRIEF`, `CASH`, `REBAL`, `MEET`, `IC`
- **Research**: `SEC`, `HUB`, `LIB`, `VALS`, `DIFF`, `THESIS`, `IDEA`, `DCF`, `COMP`, `ERN`, `OWN`, `NEWS`, `NOTES`, `CAL`, `POLY`, `EQS`, `MON`
- **Analytics**: `RISK`, `ATTR`, `PNL`, `REPORT`, `HEDGE`, `CORR`, `VOL`, `OPTS`, `MACRO`, `FX`, `COMM`, `CREDIT`, `BTST`
- **Operations**: `TRADE`, `CORP`, `ALERT`, `AUDIT`, `USERS`

Any feature with a custom `menuCategory` outside those four is appended alphabetically in both `HELP` and `MENU`. `MENU <GROUP>` matches both display categories (`MENU PORTFOLIO`, `MENU RESEARCH`, `MENU ANALYTICS`, `MENU OPERATIONS`) and legacy folder groups (`analytics`, `operations`, `reference`).

Read each feature's `manifest.ts` for exact sub-pages, options, and examples.

| Command | Alias | Group | Category | Ticker | Min role | API/DB | Purpose |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `ATTR` | `PERF` | `analytics` | `Analytics` | `none` | `view` | yes | TWR/XIRR returns, drawdowns, monthly matrices, Brinson attribution, benchmarks, exposure, and `ATTR FACTOR`. |
| `BRIEF` | `DESK` | `analytics` | `Portfolio` | `none` | `view` | no | Morning desk brief merging movers, GBP FX, calendar, alerts, pending sign-offs, and SEC filings. |
| `BTST` | `BACK` | `analytics` | `Analytics` | `none` | `view` | yes | Client-side strategy backtester with allocation modes, rebalance drag, IS/OOS splits, saved presets. |
| `CAL` | `SCHED` | `analytics` | `Research` | `optional` | `view` | yes | Event calendar merging macro releases, earnings, dividends, corp actions, catalysts, Polymarket, team events. |
| `COMM` | `CMDTY` | `analytics` | `Analytics` | `optional` | `view` | no | Commodities board (energy, metals, ags), macro ratios, and portfolio OLS commodity betas. |
| `COMP` | `PEERS` | `analytics` | `Research` | `optional` | `view` | yes | Peer comparable multiples, margins, growth, benchmarks, and shared peer groups. |
| `CORR` | `PCA` | `analytics` | `Analytics` | `none` | `view` | no | Clustered correlation matrix, 30D vs 252D correlation breakdown detector, and PCA / `N_eff`. |
| `CREDIT` | `FI` | `analytics` | `Analytics` | `none` | `view` | no | Credit spreads/ratios, Polymarket central bank rate path, and Newton-Raphson bond calculator. |
| `DCF` | `VAL` | `analytics` | `Research` | `optional` | `view` | yes | 5Y/10Y DCF models, WACC build-up, reverse DCF, sensitivity matrices, football field, saved models. |
| `EQS` | `SCAN` | `analytics` | `Research` | `none` | `view` | yes | Multi-factor equity screener and cross-sectional ranker with CSV export and saved screens. |
| `ERN` | `EARN` | `analytics` | `Research` | `optional` | `view` | yes | Earnings surprises, post-earnings drift, earnings calendar, Piotroski/Altman/Beneish scores, notes. |
| `FX` | `CURR` | `analytics` | `Analytics` | `optional` | `view` | no | G10/EM spot board, cross-rate matrix, history/vol, live G5 yield curves, CIP forwards, FX exposure. |
| `HEDGE` | `HDG` | `analytics` | `Analytics` | `optional` | `view` | yes | Beta, R-squared, hedge ratios, correlation matrices, stress tests, Black-Scholes option payoffs. |
| `LIB` | none | `analytics` | `Research` | `optional` | `view` | yes | Shared OneDrive and SharePoint links. |
| `HUB` | none | `analytics` | `Research` | `required` | `view` | no | Thesis, research links, catalysts and PM discussions for one company. |
| `VALS` | none | `analytics` | `Research` | `optional` | `view` | no | Most recently created thesis per ticker, target and price movement. |
| `DIFF` | none | `analytics` | `Research` | `optional` | `view` | no | Compare separately saved thesis memos. |
| `MEET` | `AGENDA` | `analytics` | `Portfolio` | `optional` | `view` | yes | Dated PM agenda, outcomes and escalations. |
| `IC` | none | `analytics` | `Portfolio` | `none` | `view` | no | Exposure charts, limit checks, escalation history and a one-page PDF. |
| `IDEA` | `PIPE` | `analytics` | `Research` | `optional` | `view` | yes | Research pipeline funnel, stage transitions, soft-archive, and passed-idea shadow return tracker. |
| `MACRO` | `MCR` | `analytics` | `Analytics` | `none` | `view` | yes | US Treasury yield curve, spreads, Fiscal Data, optional FRED series, FX monitor, regime notes. |
| `MON` | `WATCH` | `analytics` | `Research` | `optional` | `view` | yes | Multi-horizon watchlists with sparklines, 52W range distance, treemap heatmaps, movers. |
| `NEWS` | `FEED` | `analytics` | `Research` | `optional` | `view` | yes | Equity and market headlines, SEC Form 4, 13D/13G, 8-K events, and team pinned notes. |
| `NOTES` | `PAD` | `analytics` | `Research` | `optional` | `view` | yes | Team notes workspace, consolidated 5-source terminal notes feed, and offline local scratchpad. |
| `OPTS` | `OPT` | `analytics` | `Analytics` | `optional` | `view` | yes | 15m delayed US options chains (IV, Greeks, expected move, max pain), skew, payoff builder. |
| `OWN` | `HOLD` | `analytics` | `Research` | `optional` | `view` | yes | Institutional holder concentration, activist filings, watch lists, short interest, capital allocation. |
| `PNL` | `PL` | `analytics` | `Analytics` | `optional` | `view` | no | Multi-window P&L attribution (`1W`/`1M`/`1Y`) splitting local return vs FX translation, sector, and long/short. |
| `POLY` | `PRED` | `analytics` | `Research` | `optional` | `view` | yes | Polymarket search, probability history charts, and ticker/book catalyst links. |
| `REBAL` | `ALLOC` | `analytics` | `Portfolio` | `none` | `view` | yes | Drift tracking, MVO/risk-parity/Black-Litterman optimization, FIFO/LIFO/HIFO tax lots, wash sales. |
| `REPORT` | `TEAR` | `analytics` | `Analytics` | `none` | `view` | no | Investor monthly/quarterly tearsheet generator (`1W` window, 10D VaR, factors, holding moves) with Markdown and printable HTML exports. |
| `RISK` | `VAR` | `analytics` | `Analytics` | `none` | `view` | yes | Historical/Parametric/MC VaR/CVaR, stress tests, liquidity days, limits, and orthogonalised `FACTOR` model. |
| `THESIS` | `MEMO` | `analytics` | `Research` | `optional` | `view` | yes | Structured investment memos, bull/base/bear cases, variant perception, kill criteria, IC log. |
| `VOL` | `VIX` | `analytics` | `Analytics` | `optional` | `view` | no | VIX term structure regime, vol-targeting multiplier, and portfolio implied vs realised vol spread. |
| `ALERT` | `ALRT` | `operations` | `Operations` | `optional` | `view` | yes | Price, valuation, filing, and risk alert rules with cooldowns and acknowledged log. |
| `AUDIT` | `LOG` | `operations` | `Operations` | `none` | `view` | core | Queryable D1 `audit_log` viewer with side-by-side before/after JSON diff inspector. |
| `CASH` | `FUND` | `operations` | `Portfolio` | `none` | `view` | core | Multi-currency cash balances, T+N settlement ladder, and `TRADE FX` sweep calculator. |
| `CORP` | `CA` | `operations` | `Operations` | `optional` | `view` | core | Corporate actions (splits, dividends, ticker changes), dividend projection, daily NAV ledger. |
| `TRADE` | `BOOK` | `operations` | `Operations` | `optional` | `view` | core | Paper execution ticket, FX conversions, blotter, and PM `SIGN` approval queue with impact inspector. |
| `USERS` | none | `operations` | `Operations` | `none` | `admin` | core | User directory, role changes, deactivation, and optional Cloudflare Access allow list sync. |
| `PORT` | none | `reference` | `Portfolio` | `optional` | `view` | core | Portfolio NAV, cash, short proceeds, exposure, allocations, benchmark chart, holdings, settings. |
| `SEC` | none | `reference` | `Research` | `optional` | `view` | core | Ticker search, `DES`, `GP` price chart, `PRICE` daily closes, `FA` (as-reported + standard + `NOTES`, period options & Excel export), `FIL`, `ADD`/`EDIT`. |

## From research to a committee report

1. In OneDrive, copy a link for people with existing access. In `LIB NVDA`, select **Add link**, choose the document type, enter a title and paste the link. Use `LIB` with an empty ticker for a fund-wide folder. Research users and above can add or archive entries. All signed-in users can see the URLs. Archiving hides a link for everyone and leaves the original file and permissions intact.
2. Open `HUB NVDA` to see the company's research and prior discussions. `VALS` uses the newest memo by creation time. Save a separate memo to preserve a comparison point for `DIFF`. Editing a memo in place replaces its previous contents.
3. In MEET, click a date to see its topics and decisions. A filled count marks unresolved topics. Saved agendas lists dates in the selected month. Trade users can suggest topics and edit their own unreviewed suggestions. PMs and admins can edit any topic or move it to another date. Only admins can remove an item or a whole agenda. Removal hides it from MEET, HUB and IC and retains the audit history.
4. PMs and admins can resolve or cancel an open referral in IC. Enter a closure note and confirm. History keeps the PM rationale alongside the closure. Decisions never place trades.
5. Download PDF makes a one-page A4 summary of the current portfolio and all open referrals that fit. Breaches and warnings appear first. Counts flag omitted rows. The full text stays in IC.

Claudia stores the URL and descriptive fields in D1. It does not upload, sync or read the workbook. Use **Refresh** after another team member changes shared records. Apply migrations 0032 through 0034 before enabling these commands.

### Deferred Excel integration

Later, let analysts associate selected workbook cells or named ranges with valuation fields. Keep the workbook in OneDrive and let analysts choose when to publish a dated snapshot. Preserve the source link, author, currency and reporting period for each snapshot. This release has no workbook parsing, Excel add-in or MODEL command.

## Design philosophy, theme tokens, and UI rules

The terminal looks like one dense, minimal black, white, and blue workspace. Avoid drop shadows, border radii over 2 px, gradients, and animations longer than a 100 ms fade. Blue (`accent`) marks focus, selection, links, and key totals. Green (`up`) and red (`down`) mean positive and negative changes only, always paired with `+` or `-` signs.

`shared/theme/themes.ts` defines `light` (default) and `dark` themes across all 18 tokens (`bg`, `surface`, `border`, `text`, `textMuted`, `accent`, `accentSoft`, `up`, `down`, `stale`, `link1` to `link4`, `chart1` to `chart4`), exposed as `--color-*` CSS variables. `shared/theme/themes.test.ts` checks at least 4.5 to 1 text contrast. ESLint blocks colour literals outside `shared/theme/`. Charts read colours with `useThemeColours()`.

- Typography uses Arial throughout. Numbers use `font-variant-numeric: tabular-nums` and right alignment. Sizes are 12 px cells, 13 px body, 15 px window titles, and 18 px page headings.
- Formatting uses `1,250,300.00 GBP` (`1.25m GBP` short), `+1.27%`, `10 Dec 2026`, and `14:05 UK`. Never display UTC on screen.
- Required states from `shared/ui/` are `LoadingRows` (never a bare spinner), `EmptyState` (why empty and what to type next), `ErrorState` (what failed and a Retry button), stale grey text with age in the status bar, 409 conflicts keeping unsaved input, and permission messages naming the required role.
- Tables use sticky bold `surface` headers, 22 px rows, no zebra stripes, 1 px `border` group dividers, and bold totals rows with the key total in `accent`.
- Charts use `chart1` to `chart4` in order and include a title, units, and a source line.

## Window system, layouts, and shortcuts

Zustand (`shell/windows/windowsStore.ts`) owns window ids, commands, sub-pages, options, tickers, link groups, and focus. Dockview (`shell/windows/Dock.tsx`) owns geometry (splits, sizes, tab stacks, floating groups, and maximise).

- Each window tab (`[N]`, link dot, command, ticker, sub-page, close) is a compact pointer-draggable pill (`dndStrategy: "pointer"`, `singleTabMode: "default"`, smooth `80ms` reorder animation). Group controls (link group, updated time, Pop Out, Float/Dock, Maximise, Close group) sit in Dockview's `rightHeaderActionsComponent`. Right-clicking a tab opens the context menu; middle-clicking closes it.
- Dividers are 1 px `border` (`accent` on hover or drag) with a 6 px grab zone. Minimum window size is 240 by 160 px. In-app floating windows carry a 22 px drag header and 1 px `accent` border. Desktop OS pop-out windows (`open_popout_window`) spawn real native Tauri windows synced via `BroadcastChannel` / Tauri events (`shell/popout/`).
- `Enter` opens a tab in the focused window's group. `Shift+Enter` replaces it. `Alt+Enter` splits the focused window along its longer side. `Ctrl+Shift+T` reopens the last closed window. `Alt+D` duplicates the focused window in a split.
- `MENU` and `HELP` render manifest-driven terminal directories grouped by `displayCategoryOf(manifest)` and ordered as `Portfolio`, `Research`, `Analytics`, `Operations` (plus any custom `menuCategory` appended alphabetically). `MENU` supports `MENU <GROUP>` (matching both display categories and legacy folder groups) and `MENU <COMMAND>`. `GO` manages D1-backed personal bookmarks (`GO`, `GO <name>`, `GO SAVE <name> [command]`, `GO DELETE <name>`) wired as personal command aliases.
- The current layout autosaves locally and to D1 `user_layouts` as `_current` (un-audited). Named commands (`LAYOUT`, `LAYOUT SAVE <name>`, `LAYOUT <name>`, `LAYOUT DELETE <name>`, `LAYOUT RESET`) are audited. Built-in presets in `shell/windows/presets.ts` are `BOOK`, `REF`, `RESEARCH`, `PMDESK`, `RISKHEDGE`, `OPTIONS`, `MACROPOLY`, `CALENDAR`, and `FXDESK`. Personal layouts override presets with the same name.

| Key | Action |
| --- | --- |
| Any letter | Focus command bar |
| `Tab` | Accept autocomplete suggestion |
| `Up` / `Down` | Command history when bar is empty |
| `Esc` | Close focused window or clear command bar |
| `Ctrl+1` to `9` | Focus window 1 to 9 |
| `Ctrl+Left` / `Ctrl+Right` | Previous and next sub-page tab |
| `F1` | Help for current page |
| `Alt+Arrow` / `Alt+Shift+Arrow` | Focus or move window in that direction |
| `Alt+=` / `Alt+-` | Grow or shrink focused window |
| `Alt+M` | Maximise or restore focused window |
| `Alt+F` | Float or dock focused window |
| `Alt+[` / `Alt+]` | Previous and next tab in group |

Shortcuts match physical keys. On macOS, `Alt` is Option and `Ctrl` is Control (`HELP KEYS` renders platform-specific names).
