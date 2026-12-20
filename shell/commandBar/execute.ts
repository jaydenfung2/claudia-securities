import type { ParseResult } from "@shell/commands/parse";
import type { Registry } from "@shell/commands/registry";
import { isReserved } from "@shell/commands/reserved";
import { SHELL_COMMAND_MAP } from "@shell/commands/shellRegistry";
import { useFeedbackStore } from "@shell/feedbackStore";
import type { LayoutApi } from "@shell/windows/layoutApi";
import type { DockController } from "@shell/windows/layout";
import { useWindowsStore, type OpenMode } from "@shell/windows/windowsStore";
import { LOGOUT_URL } from "@shell/auth/logout";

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
  /** Optional ticker resolver used by GO bookmark execution. */
  lookupTicker?: (word: string) => Promise<string | null>;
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
    case "shell": {
      const upper = result.command.toUpperCase();
      if (isReserved(upper) && SHELL_COMMAND_MAP[upper].execute) {
        SHELL_COMMAND_MAP[upper].execute(result.args, {
          registry: deps.registry,
          navigate,
          mode: deps.mode,
          layoutApi: deps.layoutApi,
          controller: deps.controller,
          lookupTicker: deps.lookupTicker,
          executeResult: (res) => execute(res, deps),
        });
        return;
      }
      feedback.notice("Not available yet");
      return;
    }
  }
}

function notices(list: string[]): void {
  if (list.length > 0) useFeedbackStore.getState().notice(list.join(". "));
}
