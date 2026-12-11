# 11 Window system

Draft v0.3, 11 Dec 2026. Phases 1 to 3 built. Jayden made the decisions at the end on 10 Dec 2026 at 23:52 UK. When agreed, the rules part goes into doc 07 (see the last section) and this doc becomes the build plan.

The goal is a terminal where every window can be moved, resized, stacked as tabs, maximised, floated, popped out to a second screen and saved as part of a named layout, all from the mouse or the keyboard.

## Why windows can't be moved or resized today

Checked against `main` at 75b0f94, and by running the terminal locally in a test browser.

| What Jayden sees | Cause in the code |
|---|---|
| Windows can't be moved | `shell/windows/Dock.tsx` creates Dockview with `disableDnd: true` and hides every group's tab header (`panel.group.header.hidden = true`). Dockview drags a window by its tab, so with no tab and drag turned off there is nothing to grab |
| Windows seem not to resize | Resizing does work. In the test browser, dragging the line between HELP and PORT moved it from 700 px to 498 px. But the line is 1 px of light grey with a 4 px grab zone and no hint, so it is very hard to find |
| New windows land in odd places | Each new window splits the active one, alternating right and below by how many are open. The person can't choose where it goes |
| Nothing floats or pops out | `disableFloatingGroups: true`. Doc 07 also says "no floating overlapping windows" |
| The arrangement is lost on reload | The layout is never saved. `LAYOUT` is reserved but shows "not available yet" |

The outer app window (Tauri) is already resizable, opens at 1440 by 900 and won't go below 1000 by 640. It does not remember its size or position between launches.

## Does this need an app update?

Mostly no. The terminal's screens are hosted, so the desktop app loads them from the server each time it opens.

| Change | Where it lives | Needs a new app build? |
|---|---|---|
| Move, resize, tabs, maximise, floating, keys, layouts, presets | React shell (`shell/`) and the API (`worker/`) | No. Arrives on the next deploy and a reload, in the browser and the app alike |
| Pop-out to a separate OS window, in a browser | React shell | No |
| Pop-out to a separate OS window, inside the app | Tauri wrapper (`desktop/src-tauri/`) | Yes. The wrapper must allow the terminal to open its own pop-out page as a new native window |
| App remembers its own size and position | Tauri wrapper | Yes |

The updater has no signing key or update address yet, so for now a wrapper change means building the app again and reinstalling. Once updates are switched on, the app will update itself.

The plan below keeps all wrapper changes in one final phase, so there is only one app update.

## Model

Today the windows store is the single source of truth and Dockview only mirrors it. That stays true for what is in each window, but Dockview becomes the owner of where windows are.

| Owner | Holds |
|---|---|
| Windows store (zustand) | Each window's id, command, sub-page, options, ticker, link group, and the focused window |
| Dockview | Splits, sizes, tab stacks, floating positions, maximised group, pop-outs |
| Layout record | Both of the above, serialised together with a schema version |

A layout record is the Dockview `toJSON()` output plus the content of each window by id. Loading a layout calls `fromJSON()` and refills the store. A window whose command no longer exists, or that the person's role can't open, loads as an empty window that says so, rather than failing the whole layout.

## Interactions

### Move

- The title bar becomes the drag handle. It is rendered as Dockview's tab through `createTabComponent`, so it looks exactly as it does today (number, command, ticker, sub-page, link dot, updated time, close).
- Dragging a title bar over another window shows the five drop zones Dockview already provides. The four edges split that window, and the centre stacks the dragged window as a tab.
- Dragging to the outer edge of the whole terminal docks the window along that edge at full height or width.
- The drop preview is an `accentSoft` fill with an `accent` outline, with no animation.

### Resize

- The dividers between windows get a 6 px grab zone and the resize cursor. They show as 1 px `border`, turn `accent` on hover and while dragging.
- Double-click a divider to split the space evenly.
- Every window has a minimum of 240 by 160 px, so a page can't be squashed to nothing.
- Dockview's grid already snaps windows edge to edge, which covers "snap" from doc 07.

### Tabs

- Two or more windows in one group show as tabs. Only the active tab shows its full title bar detail. Inactive tabs show the number, command and ticker.
- Sub-page tabs (Holdings, Closed, Trades) stay inside the window under the title bar, so the two kinds of tab never mix.

### Maximise

- Double-click a title bar, or press the maximise key, to fill the terminal with that window. Do the same again to restore. Other windows keep their state underneath.

### Floating (approved by Jayden, replaces doc 07's no-floating rule)

- A window can be torn off to float above the grid, for a quick look at HELP or a lookup without disturbing the layout.
- Floating windows have a 1 px `accent` border, no shadow and no rounded corners over 2 px, matching the rest of the terminal.
- They are saved with the layout and can be dragged back into the grid at any time.

### Pop-out

- Pop out sends a window, or a whole tab group, to its own OS window, for example a blotter on a second screen. It stays part of the same terminal, so link groups, the active ticker and the command bar all still work on it.
- Closing the pop-out window returns its windows to where they came from.
- In a browser this uses Dockview's built-in pop-out, which needs a small same-origin page (`/popout.html`) served by the shell.
- In the app, the wrapper needs a handler for new windows (Tauri 2's `on_new_window`, available in the 2.13 we use) that allows only the terminal's own pop-out page, plus a change to the navigation policy. Everything else stays blocked as now.
- Pop-out positions are saved in the layout. If the second screen is missing when a layout loads, the windows come back into the main window.

## Opening windows from commands

| Typed | Result |
|---|---|
| `PORT` then Enter | Opens a new window, splitting the focused window along its longer side (wide windows split left and right, tall ones top and bottom) |
| `PORT` then Shift+Enter | Replaces the focused window's content |
| `PORT` then Alt+Enter | Opens as a new tab in the focused window's group |
| A ticker on its own | Unchanged. Sets the active ticker for the focused window's link group |

The rule "split along the longer side" keeps windows close to square instead of the current alternating pattern. The window numbers used by Ctrl+1 to 9 stay in opening order and are shown on each title bar as now.

## Keys

Alt is Option on a Mac. Ctrl+arrows are avoided for new keys because macOS uses them to switch desktops.

| Key | Action |
|---|---|
| Alt+Arrow | Focus the window to the left, right, above or below |
| Alt+Shift+Arrow | Move the focused window to that side (swaps with its neighbour) |
| Alt+= and Alt+− | Grow or shrink the focused window |
| Alt+M | Maximise or restore the focused window |
| Alt+F | Float the focused window, or dock it again |
| Alt+P | Pop out the focused window, or bring it back |
| Alt+[ and Alt+] | Previous and next tab in the focused group |

Mac and Windows differences, all shown in HELP

- HELP's Keys section shows the key names for the computer it is running on. On a Mac it shows Option (⌥) and Control (⌃), on Windows it shows Alt and Ctrl. The shell works out the platform from the app (`window.__CLAUDIA_APP__.platform`) or, in a browser, from the browser itself.
- HELP also has a short note under Keys that explains the differences. Mac users press Control, not Command, for Ctrl+1 to 9 and the sub-page keys. Option on a Mac is the same key as Alt on Windows.
- On a Mac, Control+Left and Control+Right (sub-page tabs) also switch desktops unless that is turned off in System Settings > Keyboard > Keyboard Shortcuts > Mission Control. HELP says so.
- Keys are matched by physical key, not by the character typed, because Option on a Mac types special characters (Option+= types ≠).
- `HELP KEYS` opens the Keys section on its own.

All existing keys stay as they are. Every mouse action above has a key, so the accessibility rule "every action reachable by keyboard" still holds.

## Layouts

### The current layout

- The current arrangement saves itself a few seconds after each change, and when the terminal closes. Opening the terminal restores it.
- A copy is kept in the browser at once, so a crash or a lost connection loses nothing. The server copy follows a moment later.

### Named layouts

| Command | Does |
|---|---|
| `LAYOUT` | Lists your saved layouts and the presets |
| `LAYOUT SAVE name` | Saves the current arrangement under that name |
| `LAYOUT name` | Loads it, replacing the current windows |
| `LAYOUT DELETE name` | Deletes it |
| `LAYOUT RESET` | Closes everything and starts empty |

Names are single words, like sub-pages, so they fit the command grammar.

### Presets

Presets are layouts shipped in code (`shell/windows/presets.ts`) and loaded with the same `LAYOUT name` command. They can only use commands that exist, so the first set is small and grows as features are added.

| Preset | Windows |
|---|---|
| `BOOK` | PORT on the left two thirds, TRADE on the right |
| `REF` | SEC on the left, SEC DES and SEC PRICE stacked as tabs on the right |

A person's own layout with the same name as a preset wins.

### Storage

Layouts are stored per user on the server, so they follow the person between the browser and the app and between computers. A layout is small (a few KB).

Doc 01 says layouts go in KV. With autosave, KV's free limit of 1,000 writes a day would run out quickly, so this design recommends a D1 table instead.

| Column | Holds |
|---|---|
| `user_id` | Owner |
| `name` | Layout name, or `_current` for the autosaved one |
| `version` | Layout schema version, for upgrading old records |
| `body` | The layout record as JSON |
| `updated_at` | Last save, used to keep the newest when two devices save at once |

API routes are `GET /api/layouts`, `GET`, `PUT` and `DELETE /api/layouts/:name`, open to every role (a viewer can arrange their own screen). Saving a named layout writes an audit row. Autosaves do not, to keep the audit log useful.

## Effects on features and the feature contract

Features need no change to their manifests. Two new rules go into doc 06.

1. A page must work at any size from 240 by 160 px upwards. Tables scroll, charts redraw to fit, nothing is fixed width.
2. A page must not reach for the global `window` or `document` directly (for key listeners, sizes or pop-ups). It uses the window's own element and its `ownerDocument`, or a helper from the shared UI kit. Otherwise it breaks when popped out to a second OS window.

An optional manifest hint `window: { prefers: "wide" | "tall" }` could later let the shell place a new window better. Not needed for the first phases.

## Proposed changes to doc 07

In "Window anatomy", replace the last two bullets with these.

- Windows tile, resize and snap. Drag a title bar to move a window, onto an edge to split, or onto the centre of another window to stack it as a tab.
- Dividers are 1 px `border`, `accent` on hover and drag, with a 6 px grab zone. Minimum window size is 240 by 160 px.
- A window can be maximised, floated above the grid, or popped out to its own OS window. Floating and popped-out windows follow the same anatomy, with a 1 px `accent` border and no shadow.
- The current arrangement saves itself. Named layouts are saved with `LAYOUT SAVE name` and loaded with `LAYOUT name`. Presets ship with the terminal.
- No drop shadows, no rounded corners over 2 px, no gradients, no animation beyond a 100 ms fade.

In "Keys", add the seven rows from the Keys section above, and change the Enter row to "Runs the command in a new window. Shift+Enter replaces the focused window, Alt+Enter opens a tab".

## Phased plan

| Phase | Scope | App update? |
|---|---|---|
| 1 | Move by title bar, tabs, visible dividers, minimum sizes, maximise, smarter placement, Shift+Enter and Alt+Enter, window keys, autosave of the current layout in the browser | No |
| 2 | D1 table and API for layouts, server autosave, `LAYOUT` commands, presets | No |
| 3 | Floating windows (if approved) | No |
| 4 | Pop-out windows in the browser and the app, plus the app remembering its own size and position. Deferred by Jayden until the Cloudflare deploy | Yes, once |

Each phase is one pull request, built with Sonnet subagents under the project's coding rule. Phase 1 mostly changes `shell/windows/` and `shell/commandBar/execute.ts`. The thread building the SEC pages works in `features/reference/sec/`, so overlap is small, but Phase 1 should start after its open pull request merges, to avoid conflicts in shared UI files.

## Decisions (Jayden, 10 Dec 2026)

1. **Floating windows.** Allowed, with the strict look above.
2. **Layout storage.** D1 table on the server. Jayden would also like a local copy, which the design already keeps in the browser as a backup.
3. **Current layout across devices.** One current layout that follows the person everywhere.
4. **Keys.** The Alt-based keys are approved, with clear help in HELP covering the Mac and Windows differences.
5. **Pop-out and app changes.** Wait. They are done together with the Cloudflare deploy, as one app update.
