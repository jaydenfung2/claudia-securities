import type { ParseResult } from "@shell/commands/parse";
import type { Registry } from "@shell/commands/registry";
import { useThemeStore } from "@shared/theme";
import { useFeedbackStore } from "@shell/feedbackStore";
import type { LayoutApi } from "@shell/windows/layoutApi";
import type { DockController } from "@shell/windows/layout";
import { runLayoutCommand } from "@shell/windows/layoutCommands";
import { useWindowsStore, type OpenMode } from "@shell/windows/windowsStore";
import { THEME_NAMES } from "./suggest";

import { LOGOUT_URL, signOutNow } from "@shell/auth/logout";

export { LOGOUT_URL };

export interface ExecuteDeps {
  registry: Registry;
  /** Navigation is injected so tests do not leave the page. */
  navigate?: (url: string) => void;
  /** Where new windows go (Enter split, Shift+Enter replace, Alt+Enter tab). Defaults to split. */
  mode?: OpenMode;
  /** Layout server calls. Defaults to the real API. Injected by tests. */
  layoutApi?: LayoutApi;
  /** The dock. Defaults to the live one. Injected by tests. */
  controller?: DockController | null;
}

/** Carry out a parsed command. Everything the user sees goes through the stores. */
export function execute(result: ParseResult, deps: ExecuteDeps): void {
  const windows = useWindowsStore.getState();
  const feedback = useFeedbackStore.getState();
  const mode = deps.mode;
  const navigate = deps.navigate ?? ((url: string) => window.location.assign(url));

  switch (result.kind) {
    case "empty":
      return;
    case "error":
      feedback.error(result.message);
      return;
    case "open": {
      const m = deps.registry.resolve(result.command);
      windows.openWindow({
        content: { kind: "open", command: result.command, subpage: result.subpage, options: result.options },
        ticker: result.ticker,
        takesTicker: m ? m.ticker !== "none" : false,
        mode,
      });
      notices(result.notices);
      return;
    }
    case "menu": {
      const m = deps.registry.resolve(result.command);
      windows.openWindow({
        content: { kind: "menu", command: result.command },
        ticker: result.ticker,
        takesTicker: m ? m.ticker !== "none" : false,
        mode,
      });
      notices(result.notices);
      return;
    }
    case "setTicker":
      windows.setActiveTicker(result.ticker);
      feedback.notice(`Active ticker ${result.ticker}`);
      return;
    case "search":
      windows.openWindow({ content: { kind: "search", text: result.text }, mode });
      return;
    case "help":
      windows.openWindow({ content: { kind: "help", command: result.command }, mode });
      return;
    case "shell":
      runShell(result.command, result.args, navigate, deps);
      return;
  }
}

function notices(list: string[]): void {
  if (list.length > 0) useFeedbackStore.getState().notice(list.join(". "));
}

function runShell(command: string, args: string[], navigate: (url: string) => void, deps: ExecuteDeps): void {
  const feedback = useFeedbackStore.getState();
  switch (command) {
    case "LOGOUT":
      signOutNow(navigate);
      return;
    case "SET": {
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
      return;
    }
    case "LAYOUT":
      // Fire and forget: the result appears on the feedback line.
      void runLayoutCommand(args, {
        registry: deps.registry,
        api: deps.layoutApi,
        controller: deps.controller,
        mode: deps.mode,
      });
      return;
    default:
      feedback.notice("Not available yet");
  }
}
