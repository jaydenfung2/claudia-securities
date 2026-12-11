import type { ParseResult } from "@shell/commands/parse";
import type { Registry } from "@shell/commands/registry";
import { useThemeStore } from "@shared/theme";
import { useFeedbackStore } from "@shell/feedbackStore";
import { useWindowsStore } from "@shell/windows/windowsStore";
import { THEME_NAMES } from "./suggest";

import { LOGOUT_URL } from "@shell/auth/logout";

export { LOGOUT_URL };

export interface ExecuteDeps {
  registry: Registry;
  /** Navigation is injected so tests do not leave the page. */
  navigate?: (url: string) => void;
}

/** Carry out a parsed command. Everything the user sees goes through the stores. */
export function execute(result: ParseResult, deps: ExecuteDeps): void {
  const windows = useWindowsStore.getState();
  const feedback = useFeedbackStore.getState();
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
      });
      notices(result.notices);
      return;
    }
    case "setTicker":
      windows.setActiveTicker(result.ticker);
      feedback.notice(`Active ticker ${result.ticker}`);
      return;
    case "search":
      windows.openWindow({ content: { kind: "search", text: result.text } });
      return;
    case "help":
      windows.openWindow({ content: { kind: "help", command: result.command } });
      return;
    case "shell":
      runShell(result.command, result.args, navigate);
      return;
  }
}

function notices(list: string[]): void {
  if (list.length > 0) useFeedbackStore.getState().notice(list.join(". "));
}

function runShell(command: string, args: string[], navigate: (url: string) => void): void {
  const feedback = useFeedbackStore.getState();
  switch (command) {
    case "LOGOUT":
      navigate(LOGOUT_URL);
      return;
    case "SET": {
      const [what, value] = args;
      if (what !== "THEME") {
        feedback.error("SET takes THEME <name>, e.g. SET THEME DARK.");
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
    default:
      feedback.notice("Not available yet");
  }
}
