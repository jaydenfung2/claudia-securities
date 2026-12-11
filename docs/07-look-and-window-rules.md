# 07 Look and window rules

Draft v0.1, 10 Dec 2026. When agreed, this becomes `/shared/DESIGN.md` and the shared UI kit implements it, so features get it for free.

The goal is that every feature looks and behaves like one terminal, not like separate apps. The look is minimal black, white and blue, dense and with no decoration.

## Colours

The scheme is black, white and one blue. Colours are never written into feature code. Every colour comes from a named token in the theme config (see below), so the whole scheme can be changed in one file.

| Token | Default (light) | Use |
|---|---|---|
| `bg` | #FFFFFF | Window background |
| `surface` | #F5F5F5 | Title bars, status bars, table header rows |
| `border` | #E0E0E0 | Window edges and group lines |
| `text` | #000000 | Body text, labels and numbers |
| `textMuted` | #6B6B6B | Secondary labels, inactive tabs |
| `accent` | #0A5BFF | Focused window outline, command bar caret, selected row, links, key totals |
| `accentSoft` | #E6EEFF | Selected row fill, hover |
| `up` | #0A8F3C | A positive change or P&L |
| `down` | #D11A2A | A negative change or P&L |
| `stale` | #9E9E9E | Data older than allowed |
| `link1` to `link4` | Blue shades | Link group dots on title bars (four groups at most) |
| `chart1` to `chart4` | #0A5BFF, #000000, #7FA6FF, #9E9E9E | Chart series in order |

Blue is the only accent. It marks focus, selection and the one thing on a page that matters most. Green and red mean up and down and nothing else.

## Theme config

The colours live in one file, `shared/theme/themes.ts`. The shell turns the active theme into CSS variables (`--color-bg`, `--color-accent` and so on) on the page root, and the shared UI kit uses only those variables.

```ts
// shared/theme/themes.ts
export const themes = {
  light: {
    bg: "#FFFFFF", surface: "#F5F5F5", border: "#E0E0E0",
    text: "#000000", textMuted: "#6B6B6B",
    accent: "#0A5BFF", accentSoft: "#E6EEFF",
    up: "#0A8F3C", down: "#D11A2A", stale: "#9E9E9E",
    link1: "#0A5BFF", link2: "#4D86FF", link3: "#7FA6FF", link4: "#002E8A",
    chart1: "#0A5BFF", chart2: "#000000", chart3: "#7FA6FF", chart4: "#9E9E9E",
  },
  dark: {
    bg: "#000000", surface: "#111111", border: "#2A2A2A",
    text: "#FFFFFF", textMuted: "#A0A0A0",
    accent: "#3D7DFF", accentSoft: "#0D1F44",
    up: "#2FBF5B", down: "#FF4D5A", stale: "#6B6B6B",
    link1: "#3D7DFF", link2: "#6E9DFF", link3: "#A3C1FF", link4: "#1F4FCC",
    chart1: "#3D7DFF", chart2: "#FFFFFF", chart3: "#A3C1FF", chart4: "#6B6B6B",
  },
} as const;

export const defaultTheme = "light";
```

Rules for the config

1. Every theme must define every token. A type check fails the build if one is missing.
2. Feature code and CSS never contain a hex value. Lint fails on any colour literal outside `shared/theme/`.
3. Charts read their colours from the same tokens through a helper (`useThemeColours()`), because chart libraries need values, not CSS variables.
4. Adding a theme means adding one entry to `themes`. Changing the scheme means editing values in one place.
5. Each theme is checked in CI for text contrast of at least 4.5 to 1 against `bg` and `surface`.

A user setting to pick a theme is planned for later. The theme name will be stored with the user's settings in KV and applied when the shell loads, with `defaultTheme` used until then. Fonts, sizes and spacing can move into the same config later if needed.

## Type

- Arial throughout, for headings, labels, body and numbers. Headings are bold.
- Numbers use tabular figures (`font-variant-numeric: tabular-nums`) and are right-aligned so columns line up.
- Sizes are 12 px for table cells, 13 px for body, 15 px for window titles, 18 px for page headings. Nothing larger inside a window.

## Numbers, dates and times

| Kind | Format | Example |
|---|---|---|
| Money | Thousands separators, currency code after | 1,250,300.00 GBP |
| Large money in summaries | Short form with code | 1.25m GBP |
| Percentages | Two decimals, sign on changes | +1.27% |
| Prices | As many decimals as the security quotes | 412.35 |
| Quantity | No decimals unless fractional | 12,000 |
| Negative numbers | Minus sign and `down` colour | −3,400.00 |
| Dates | Day, short month, year | 10 Dec 2026 |
| Times | 24-hour with UK | 14:05 UK |
| Timestamps | Both | 10 Dec 2026 14:05:12 UK |

All times shown are UK time (GMT or BST as it applies). Nothing on screen shows UTC.

## Window anatomy

```
+--------------------------------------------------------------+
| OPTS  MSFT  CHAIN      ● link 1      updated 14:05:12 UK   ✕ |  title bar (surface)
+--------------------------------------------------------------+
| Overview   CHAIN   SKEW                          filters ▾   |  sub-page tabs
+--------------------------------------------------------------+
|                                                              |
|   page content, built only from the shared UI kit            |
|                                                              |
+--------------------------------------------------------------+
| source provider · prices up to 1 min old · 42 rows           |  status bar (surface)
+--------------------------------------------------------------+
```

- The title bar always shows the command, ticker, sub-page, link group, last update time and close.
- Sub-pages are tabs under the title bar, in manifest order.
- The status bar always shows data source, data age and row count.
- Windows tile, resize and snap. Drag a title bar to move a window, onto an edge to split, or onto the centre of another window to stack it as a tab.
- Dividers are 1 px `border`, `accent` on hover and drag, with a 6 px grab zone. Minimum window size is 240 by 160 px.
- A window can be maximised or floated above the grid. Floating windows follow the same anatomy, with a 1 px `accent` border and no shadow. Pop-out to a separate OS window comes later (doc 11).
- The current arrangement saves itself and follows the person between devices. Named layouts are saved with `LAYOUT SAVE name` and loaded with `LAYOUT name`. Presets ship with the terminal.
- No drop shadows, no rounded corners over 2 px, no gradients, no animation beyond a 100 ms fade.

## States

| State | Shows |
|---|---|
| Loading | Grey placeholder rows in the shape of the content, never a spinner alone |
| Empty | One line saying why it is empty and what to type next |
| Error | One line with what failed and a Retry button. Details on hover |
| Stale | Last data in `stale` grey with its age in the status bar |
| Conflict (409) | "Someone else changed this. Refresh to see their version", unsaved input kept |
| No permission | "Your role cannot do this" with the role needed |

## Tables

- Header row in `surface`, bold, sticky on scroll.
- Rows 22 px high. No zebra stripes, a 1 px `border` line between groups only.
- Text left-aligned, numbers right-aligned.
- Click a header to sort, the sort shown by a small arrow.
- Totals row at the bottom, bold, with the key total in `accent`.

## Charts

- Series take `chart1` to `chart4` in order. More series vary line style rather than adding colours.
- Up and down bars or candles use `up` and `down`.
- Axis labels in `textMuted`, gridlines in `border`.
- Every chart has a title, units and a source line.

## Keys

| Key | Action |
|---|---|
| Any letter | Focuses the command bar |
| Enter | Runs the command in a new window. Shift+Enter replaces the focused window, Alt+Enter opens a tab |
| Tab | Accepts the suggestion |
| Up and Down | Command history when the bar is empty |
| Esc | Closes the focused window, or clears the command bar |
| Ctrl+1 to 9 | Focuses window 1 to 9 |
| Ctrl+Left, Ctrl+Right | Previous and next sub-page tab |
| F1 | Help for the current page |
| Alt+Arrow | Focus the window to that side |
| Alt+Shift+Arrow | Move the focused window to that side |
| Alt+= and Alt+− | Grow or shrink the focused window |
| Alt+M | Maximise or restore |
| Alt+F | Float or dock |
| Alt+[ and Alt+] | Previous and next tab in the group |

On a Mac, Alt is Option and Ctrl is Control (not Command). HELP shows the right key names for each computer, and `HELP KEYS` shows only the keys.

## Accessibility

- Text contrast at least 4.5 to 1 against its background.
- Up and down are never shown by colour alone. Signs (+ and −) are always there too.
- Every action reachable by keyboard.
