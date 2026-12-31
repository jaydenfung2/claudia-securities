import { errorText } from "@shared/api/errorText";
import { syncNow } from "@shared/local";
import { refreshPrices } from "@shared/market/priceStore";
import { useThemeStore } from "@shared/theme";
import { useBookmarksStore } from "@shell/commandBar/bookmarksStore";
import { parseCommand } from "@shell/commands/parse";
import type { Registry } from "@shell/commands/registry";
import { HELP_KEYS_TOPIC, RESERVED_WORDS, type ReservedWord } from "@shell/commands/reserved";
import { useFeedbackStore } from "@shell/feedbackStore";
import { signOutNow } from "@shell/auth/logout";
import type { DockController } from "@shell/windows/layout";
import type { LayoutApi } from "@shell/windows/layoutApi";
import { runLayoutCommand } from "@shell/windows/layoutCommands";
import { PRESETS } from "@shell/windows/presets";
import { selectActiveTicker, selectFocusedWindow, useWindowsStore, type OpenMode, type WindowState } from "@shell/windows/windowsStore";

export const THEME_NAMES = ["light", "dark"] as const;

export interface ShellWord {
  word: string;
  detail: string;
}

export interface ShellSuggestContext {
  registry: Registry;
  commandWords: () => ShellWord[];
}

export interface ShellExecuteContext {
  registry: Registry;
  navigate: (url: string) => void;
  mode?: OpenMode;
  layoutApi?: LayoutApi;
  controller?: DockController | null;
  lookupTicker?: (word: string) => Promise<string | null>;
  executeResult?: (result: Awaited<ReturnType<typeof parseCommand>>) => void;
}

export interface ShellCommandDescriptor {
  command: ReservedWord;
  description: string;
  usage?: string;
  suggestArgs?: (done: string[], current: string, ctx: ShellSuggestContext) => ShellWord[];
  execute?: (args: string[], ctx: ShellExecuteContext) => void;
}

function startsWith(candidate: string, typed: string): boolean {
  return candidate.toUpperCase().startsWith(typed.toUpperCase());
}

/** Build a launchable command string for the currently focused window (used by `GO SAVE <name>`). */
export function commandTextForWindow(win: WindowState | null): string | null {
  if (!win) return null;
  const c = win.content;
  switch (c.kind) {
    case "open": {
      const opts = Object.entries(c.options).map(([k, v]) => `${k}=${v}`);
      return [c.command, win.ticker, c.subpage, ...opts].filter(Boolean).join(" ");
    }
    case "menu":
      return c.command ? `MENU ${c.command}` : c.group ? `MENU ${c.group}` : "MENU";
    case "help":
      return c.command ? `HELP ${c.command}` : "HELP";
    case "search":
      return c.text;
    case "layouts":
      return "LAYOUT";
    case "go":
      return "GO";
  }
}

const LAYOUT_ARGS: ShellWord[] = [
  { word: "SAVE", detail: "Save the windows as a layout" },
  { word: "DELETE", detail: "Delete a saved layout" },
  { word: "RESET", detail: "Close all windows" },
  ...PRESETS.map((p) => ({ word: p.name, detail: `Preset: ${p.description}` })),
];

const GROUP_WORDS: ShellWord[] = [
  { word: "ANALYTICS", detail: "Analytics features" },
  { word: "OPERATIONS", detail: "Operations features" },
  { word: "REFERENCE", detail: "Reference features" },
];

function menuArgWords(registry: Registry): ShellWord[] {
  const seen = new Set<string>();
  const out: ShellWord[] = [];
  const push = (word: string, detail: string) => {
    const key = word.toUpperCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ word, detail });
  };
  for (const g of GROUP_WORDS) push(g.word, g.detail);
  for (const m of registry.list()) {
    if (m.menuCategory) push(m.menuCategory.toUpperCase(), `Category: ${m.menuCategory}`);
    push(m.command, `${m.title} sub-pages`);
  }
  return out;
}

function runGoCommand(args: string[], ctx: ShellExecuteContext): void {
  const windows = useWindowsStore.getState();
  const feedback = useFeedbackStore.getState();
  const bookmarks = useBookmarksStore.getState();
  const first = args[0]?.toUpperCase();

  if (!first) {
    windows.openWindow({ content: { kind: "go" }, mode: ctx.mode });
    return;
  }

  if (first === "SAVE") {
    const name = args[1]?.toUpperCase();
    if (!name) {
      feedback.error("GO SAVE takes a bookmark name, e.g. GO SAVE DESK.");
      return;
    }
    const explicit = args.slice(2).join(" ").trim();
    const commandText = explicit || commandTextForWindow(selectFocusedWindow(windows));
    if (!commandText) {
      feedback.error("GO SAVE needs an open window or a command, e.g. GO SAVE DESK PORT.");
      return;
    }
    void bookmarks
      .saveBookmark(name, commandText)
      .then((saved) => feedback.notice(`Bookmark ${saved.name} saved (${saved.commandText})`))
      .catch((e) => feedback.error(errorText(e)));
    return;
  }

  if (first === "DELETE") {
    const name = args[1]?.toUpperCase();
    if (!name) {
      feedback.error("GO DELETE takes a bookmark name, e.g. GO DELETE DESK.");
      return;
    }
    void bookmarks
      .deleteBookmark(name)
      .then((deleted) => {
        if (deleted) feedback.notice(`Bookmark ${name} deleted`);
        else feedback.error(`No bookmark called ${name}. Type GO for the list.`);
      })
      .catch((e) => feedback.error(errorText(e)));
    return;
  }

  const bookmark = bookmarks.findBookmark(first);
  if (!bookmark) {
    feedback.error(`No bookmark called ${first}. Type GO for the list.`);
    return;
  }
  const activeTicker = selectActiveTicker(windows);
  const lookup = ctx.lookupTicker ?? (() => Promise.resolve(null));
  void parseCommand(bookmark.commandText, {
    registry: ctx.registry,
    activeTicker,
    lookupTicker: lookup,
  }).then((res) => {
    if (ctx.executeResult) ctx.executeResult(res);
  });
}

function runMenuCommand(args: string[], ctx: ShellExecuteContext): void {
  const windows = useWindowsStore.getState();
  const first = args.join(" ").trim();
  if (!first) {
    windows.openWindow({ content: { kind: "menu", command: null }, mode: ctx.mode });
    return;
  }
  const manifest = args.length === 1 ? ctx.registry.resolve(first) : undefined;
  if (manifest) {
    windows.openWindow({
      content: { kind: "menu", command: manifest.command },
      ticker: manifest.ticker !== "none" ? selectActiveTicker(windows) : null,
      takesTicker: manifest.ticker !== "none",
      mode: ctx.mode,
    });
    return;
  }
  windows.openWindow({ content: { kind: "menu", command: null, group: first }, mode: ctx.mode });
}

function runSetCommand(args: string[]): void {
  const feedback = useFeedbackStore.getState();
  const [what, value] = args;
  if (what === "TICKER") {
    if (!value || value === "NONE" || value === "CLEAR" || value === "-") {
      useWindowsStore.getState().clearActiveTicker();
      feedback.notice("Active ticker cleared");
      return;
    }
    feedback.error("SET TICKER takes NONE or CLEAR to unselect the active ticker.");
    return;
  }
  if (what !== "THEME") {
    feedback.error("SET takes THEME <name> or TICKER NONE, e.g. SET THEME DARK.");
    return;
  }
  const name = THEME_NAMES.find((t) => t === value?.toLowerCase());
  if (!name) {
    feedback.error(`SET THEME takes ${THEME_NAMES.join(" or ")}.`);
    return;
  }
  useThemeStore.getState().setTheme(name);
  feedback.notice(`Theme ${name}`);
}

function runClearCommand(args: string[]): void {
  const feedback = useFeedbackStore.getState();
  if (args.length === 0 || (args.length === 1 && args[0] === "TICKER")) {
    useWindowsStore.getState().clearActiveTicker();
    feedback.notice("Active ticker cleared");
    return;
  }
  feedback.error("CLEAR takes no arguments (clears the active ticker).");
}

function runRefreshCommand(): void {
  const feedback = useFeedbackStore.getState();
  feedback.notice("Refreshing all pages...");
  void Promise.allSettled([syncNow({ fresh: true }), refreshPrices({ force: true })]).finally(() => {
    const ws = useWindowsStore.getState();
    ws.refreshAllWindows();
    const count = ws.windows.length;
    feedback.notice(count > 0 ? `Refreshed ${count} open ${count === 1 ? "page" : "pages"}` : "Synced data");
  });
}

export const SHELL_COMMANDS: readonly ShellCommandDescriptor[] = [
  {
    command: "HELP",
    description: "Help for a command or all commands",
    usage: "HELP [command|KEYS]",
    suggestArgs: (done, current, ctx) => {
      if (done.length !== 1) return [];
      return [...ctx.commandWords(), { word: HELP_KEYS_TOPIC, detail: "Keys for windows and the command bar" }].filter(
        (c) => startsWith(c.word, current),
      );
    },
    execute: (args, ctx) => {
      useWindowsStore.getState().openWindow({ content: { kind: "help", command: args[0] ?? null }, mode: ctx.mode });
    },
  },
  {
    command: "MENU",
    description: "Browse terminal commands, categories, and sub-pages",
    usage: "MENU [group|command]",
    suggestArgs: (done, current, ctx) => {
      if (done.length !== 1) return [];
      return menuArgWords(ctx.registry).filter((w) => startsWith(w.word, current));
    },
    execute: runMenuCommand,
  },
  {
    command: "GO",
    description: "Open saved bookmarks, recent commands, and layout presets",
    usage: "GO [name | SAVE <name> [cmd...] | DELETE <name>]",
    suggestArgs: (done, current) => {
      const bookmarks = useBookmarksStore.getState().bookmarks;
      if (done.length === 1) {
        return [
          { word: "SAVE", detail: "Save focused window or command as a bookmark" },
          { word: "DELETE", detail: "Delete a saved bookmark" },
          ...bookmarks.map((b) => ({ word: b.name, detail: b.label ? `${b.label} — ${b.commandText}` : b.commandText })),
        ].filter((w) => startsWith(w.word, current));
      }
      if (done.length === 2 && done[1]?.toUpperCase() === "DELETE") {
        return bookmarks
          .map((b) => ({ word: b.name, detail: b.commandText }))
          .filter((w) => startsWith(w.word, current));
      }
      return [];
    },
    execute: runGoCommand,
  },
  {
    command: "LAYOUT",
    description: "List, save and load window layouts, e.g. LAYOUT SAVE MYDESK",
    usage: "LAYOUT [name | SAVE <name> | DELETE <name> | RESET]",
    suggestArgs: (done, current) => {
      if (done.length !== 1) return [];
      return LAYOUT_ARGS.filter((a) => startsWith(a.word, current));
    },
    execute: (args, ctx) => {
      // Fire and forget: the result appears on the feedback line.
      void runLayoutCommand(args, {
        registry: ctx.registry,
        api: ctx.layoutApi,
        controller: ctx.controller,
        mode: ctx.mode,
      });
    },
  },
  {
    command: "LOGOUT",
    description: "Sign out",
    usage: "LOGOUT",
    execute: (_args, ctx) => {
      signOutNow(ctx.navigate);
    },
  },
  {
    command: "SET",
    description: "Change a setting, e.g. SET THEME DARK",
    usage: "SET <THEME light|dark | TICKER NONE>",
    suggestArgs: (done, current) => {
      if (done.length === 1) {
        return [
          { word: "THEME", detail: "Switch light or dark" },
          { word: "TICKER", detail: "Clear the active ticker (SET TICKER NONE)" },
        ].filter((w) => startsWith(w.word, current));
      }
      if (done.length === 2 && (done[1] ?? "").toUpperCase() === "THEME") {
        return THEME_NAMES.filter((t) => startsWith(t, current)).map((t) => ({
          word: t.toUpperCase(),
          detail: `${t} theme`,
        }));
      }
      if (done.length === 2 && (done[1] ?? "").toUpperCase() === "TICKER") {
        return [
          { word: "NONE", detail: "Unselect the active ticker" },
          { word: "CLEAR", detail: "Unselect the active ticker" },
        ].filter((w) => startsWith(w.word, current));
      }
      return [];
    },
    execute: (args) => runSetCommand(args),
  },
  {
    command: "REFRESH",
    description: "Refresh all open pages, shared data, and live prices",
    usage: "REFRESH",
    execute: () => runRefreshCommand(),
  },
  {
    command: "CLEAR",
    description: "Clear the active ticker",
    usage: "CLEAR",
    execute: (args) => runClearCommand(args),
  },
  {
    command: "CLR",
    description: "Clear the active ticker (short alias for CLEAR)",
    usage: "CLR",
    execute: (args) => runClearCommand(args),
  },
];

export const SHELL_COMMAND_MAP: Record<ReservedWord, ShellCommandDescriptor> = Object.fromEntries(
  SHELL_COMMANDS.map((d) => [d.command, d]),
) as Record<ReservedWord, ShellCommandDescriptor>;

export const SHELL_COMMAND_HELP: Record<(typeof RESERVED_WORDS)[number], string> = Object.fromEntries(
  RESERVED_WORDS.map((w) => [w, SHELL_COMMAND_MAP[w].description]),
) as Record<(typeof RESERVED_WORDS)[number], string>;
