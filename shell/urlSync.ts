import { useEffect } from "react";
import { fromUrl, toUrl } from "@shell/commands/url";
import type { Registry } from "@shell/commands/registry";
import { execute } from "@shell/commandBar/execute";
import { selectFocusedWindow, useWindowsStore } from "./windows/windowsStore";

/** URL of the focused window: its feature URL, or "/" for built-in pages. */
export function urlForFocused(): string {
  const { windows, focusedId } = useWindowsStore.getState();
  const w = selectFocusedWindow({ windows, focusedId });
  if (w?.content.kind === "open") {
    return toUrl({
      kind: "open",
      command: w.content.command,
      ticker: w.ticker,
      subpage: w.content.subpage,
      options: w.content.options,
      notices: [],
    });
  }
  return "/";
}

/** Open the window named by the URL on first load, then keep the URL in step with focus. */
export function useUrlSync(registry: Registry): void {
  useEffect(() => {
    const initial = fromUrl(window.location.pathname, window.location.search, registry);
    // StrictMode runs effects twice in dev: only open the URL's window once.
    if (initial && useWindowsStore.getState().windows.length === 0) execute(initial, { registry });
    const write = () => {
      const url = urlForFocused();
      if (url !== window.location.pathname + window.location.search) window.history.replaceState(null, "", url);
    };
    write();
    return useWindowsStore.subscribe(write);
  }, [registry]);
}
