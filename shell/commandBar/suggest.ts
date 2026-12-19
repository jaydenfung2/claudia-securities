import type { Registry } from "@shell/commands/registry";
import { HELP_KEYS_TOPIC, RESERVED_WORDS } from "@shell/commands/reserved";
import { PRESETS } from "@shell/windows/presets";

export interface Suggestion {
  /** Full replacement for the bar text (without trailing space). */
  insert: string;
  label: string;
  detail: string;
}

export const SHELL_COMMAND_HELP: Record<(typeof RESERVED_WORDS)[number], string> = {
  HELP: "Help for a command or all commands",
  GO: "Go to a saved place (not available yet)",
  MENU: "Terminal menu (not available yet)",
  LAYOUT: "List, save and load window layouts, e.g. LAYOUT SAVE MYDESK",
  LOGOUT: "Sign out",
  SET: "Change a setting, e.g. SET THEME DARK",
};

export const THEME_NAMES = ["light", "dark"] as const;

interface Word {
  word: string;
  detail: string;
}

function startsWith(candidate: string, typed: string): boolean {
  return candidate.toUpperCase().startsWith(typed.toUpperCase());
}

function commandWords(registry: Registry): Word[] {
  const out: Word[] = [];
  for (const m of registry.list()) {
    out.push({ word: m.command, detail: m.title });
    for (const a of m.aliases) out.push({ word: a, detail: `${m.title} (alias of ${m.command})` });
  }
  for (const w of RESERVED_WORDS) out.push({ word: w, detail: SHELL_COMMAND_HELP[w] });
  return out;
}

const LAYOUT_ARGS: Word[] = [
  { word: "SAVE", detail: "Save the windows as a layout" },
  { word: "DELETE", detail: "Delete a saved layout" },
  { word: "RESET", detail: "Close all windows" },
  ...PRESETS.map((p) => ({ word: p.name, detail: `Preset: ${p.description}` })),
];

/**
 * Suggestions for the text in the bar: commands and aliases, then (once a
 * command is typed) its sub-pages and option names, plus the shell commands.
 * Ticker suggestions are merged in by the bar from suggestTickers().
 */
export function suggest(input: string, registry: Registry): Suggestion[] {
  if (input.trim() === "") return [];
  const endsWithSpace = /\s$/.test(input);
  const words = input.trim().split(/\s+/);
  const current = endsWithSpace ? "" : (words[words.length - 1] ?? "");
  const done = endsWithSpace ? words : words.slice(0, -1);
  const prefix = done.join(" ");
  const make = (word: string, detail: string): Suggestion => ({
    insert: prefix ? `${prefix} ${word}` : word,
    label: word,
    detail,
  });

  // First word: any command, alias or shell command.
  if (done.length === 0) {
    return commandWords(registry)
      .filter((c) => startsWith(c.word, current))
      .sort((a, b) => a.word.length - b.word.length || a.word.localeCompare(b.word))
      .map((c) => make(c.word, c.detail));
  }

  const first = (done[0] ?? "").toUpperCase();

  if (first === "HELP" && done.length === 1) {
    return [...commandWords(registry), { word: HELP_KEYS_TOPIC, detail: "Keys for windows and the command bar" }]
      .filter((c) => startsWith(c.word, current))
      .map((c) => make(c.word, c.detail));
  }

  if (first === "SET") {
    if (done.length === 1) {
      return [
        { word: "THEME", detail: "Switch light or dark" },
        { word: "TICKER", detail: "Clear the active ticker (SET TICKER NONE)" },
      ]
        .filter((w) => startsWith(w.word, current))
        .map((w) => make(w.word, w.detail));
    }
    if (done.length === 2 && (done[1] ?? "").toUpperCase() === "THEME") {
      return THEME_NAMES.filter((t) => startsWith(t, current)).map((t) => make(t.toUpperCase(), `${t} theme`));
    }
    if (done.length === 2 && (done[1] ?? "").toUpperCase() === "TICKER") {
      return [
        { word: "NONE", detail: "Unselect the active ticker" },
        { word: "CLEAR", detail: "Unselect the active ticker" },
      ]
        .filter((w) => startsWith(w.word, current))
        .map((w) => make(w.word, w.detail));
    }
    return [];
  }

  if (first === "LAYOUT") {
    if (done.length !== 1) return [];
    return LAYOUT_ARGS.filter((a) => startsWith(a.word, current)).map((a) => make(a.word, a.detail));
  }

  const manifest = registry.resolve(first);
  if (!manifest) return [];
  const out: Suggestion[] = [];
  const typedSubpages = done.slice(1).filter((w) => !w.includes("="));
  if (typedSubpages.length < 2) {
    for (const [key, def] of Object.entries(manifest.subpages)) {
      if (key !== "" && startsWith(key, current)) out.push(make(key, def.title));
    }
  }
  if (current !== "" && !current.includes("=")) {
    for (const [name, type] of Object.entries(manifest.options)) {
      if (name.toUpperCase().startsWith(current.toUpperCase())) out.push(make(`${name}=`, `option (${type})`));
    }
  }
  return out;
}

/** Text after accepting a suggestion: ready for the next word. */
export function accept(s: Suggestion): string {
  return s.insert.endsWith("=") ? s.insert : `${s.insert} `;
}

/**
 * The word being typed when it could be a ticker (the first word, or the word
 * after a command that takes one), otherwise null.
 */
export function tickerPrefixOf(input: string, registry: Registry): string | null {
  if (/\s$/.test(input) || input.trim() === "") return null;
  const words = input.trim().split(/\s+/);
  const current = words[words.length - 1] ?? "";
  if (current.includes("=")) return null;
  if (words.length === 1) return current;
  if (words.length === 2) {
    const m = registry.resolve(words[0] ?? "");
    if (m && m.ticker !== "none") return current;
  }
  return null;
}

/**
 * Merge for the dropdown, in the order of doc 02: commands, then tickers, then
 * sub-pages. `base` holds commands (first word) or sub-pages and options (later
 * words), so tickers go after it for the first word and before it otherwise.
 * When the first group would use every slot, tickers still keep up to
 * `reserveForTickers` of them, so a short prefix like "M" shows both.
 */
export function mergeSuggestions(
  base: Suggestion[],
  tickers: Suggestion[],
  firstWord: boolean,
  max: number,
  reserveForTickers = 3,
): Suggestion[] {
  if (!firstWord) return [...tickers, ...base].slice(0, max);
  const tickerSlots = Math.min(tickers.length, reserveForTickers);
  const commands = base.slice(0, Math.max(0, max - tickerSlots));
  return [...commands, ...tickers.slice(0, max - commands.length)];
}
