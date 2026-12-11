import { useEffect } from "react";
import { fromUrl, toUrl } from "@shell/commands/url";
import type { Registry } from "@shell/commands/registry";
import { execute } from "@shell/commandBar/execute";
import { selectFocusedWindow, useWindowsStore, type WindowState } from "./windows/windowsStore";

function urlOf(w: WindowState | null): string {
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

/** URL of the focused window: its feature URL, or "/" for built-in pages. */
export function urlForFocused(): string {
  const { windows, focusedId } = useWindowsStore.getState();
  return urlOf(selectFocusedWindow({ windows, focusedId }));
}

/** Open the window named by the URL on first load, then keep the URL in step with focus. */
export function useUrlSync(registry: Registry): void {
  useEffect(() => {
    const initial = fromUrl(window.location.pathname, window.location.search, registry);
    // The dock may have restored a saved layout first: the deep link opens into it. A window
    // already showing that URL (a restored one, or one opened by StrictMode's first effect run
    // in dev) is focused instead of opened again.
    if (initial && initial.kind === "open") {
      const { windows, focusWindow } = useWindowsStore.getState();
      const url = toUrl(initial);
      const existing = windows.find((w) => urlOf(w) === url);
      if (existing) focusWindow(existing.id);
      else execute(initial, { registry });
    } else if (initial && useWindowsStore.getState().windows.length === 0) execute(initial, { registry });
    const write = () => {
      const url = urlForFocused();
      if (url !== window.location.pathname + window.location.search) window.history.replaceState(null, "", url);
    };
    write();
    return useWindowsStore.subscribe(write);
  }, [registry]);
}
