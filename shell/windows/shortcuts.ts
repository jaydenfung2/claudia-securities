import { useEffect } from "react";
import type { Registry } from "@shell/commands/registry";
import { execute } from "@shell/commandBar/execute";
import { selectFocusedWindow, useWindowsStore } from "./windowsStore";

/** Switch the focused window's sub-page tab by `delta` (wraps around). */
export function switchSubpage(registry: Registry, delta: number): void {
  const { windows, focusedId, setSubpage } = useWindowsStore.getState();
  const w = selectFocusedWindow({ windows, focusedId });
  if (!w || w.content.kind !== "open") return;
  const keys = Object.keys(registry.resolve(w.content.command)?.subpages ?? {});
  if (keys.length < 2) return;
  const at = Math.max(0, keys.indexOf(w.content.subpage));
  const next = keys[(at + delta + keys.length) % keys.length];
  if (next !== undefined) setSubpage(w.id, next);
}

/** F1: help for the focused window's command, or the general help. */
export function openHelpForFocused(registry: Registry): void {
  const { windows, focusedId } = useWindowsStore.getState();
  const w = selectFocusedWindow({ windows, focusedId });
  const c = w?.content;
  const command = c && (c.kind === "open" || c.kind === "menu") ? c.command : c?.kind === "help" ? c.command : null;
  execute({ kind: "help", command }, { registry });
}

/**
 * Terminal-wide keys that do not belong to the command bar: Ctrl+1..9, Ctrl+Left
 * and Right, F1, and Esc when focus is outside the bar. Handlers that already
 * handled a key call preventDefault, which is skipped here.
 */
export function useGlobalKeys(registry: Registry): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const ctrl = e.ctrlKey && !e.altKey && !e.metaKey;
      if (ctrl && /^[1-9]$/.test(e.key)) {
        e.preventDefault();
        useWindowsStore.getState().focusByIndex(Number(e.key));
      } else if (ctrl && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        switchSubpage(registry, e.key === "ArrowRight" ? 1 : -1);
      } else if (e.key === "F1") {
        e.preventDefault();
        openHelpForFocused(registry);
      } else if (e.key === "Escape") {
        const { focusedId, closeWindow } = useWindowsStore.getState();
        if (focusedId) {
          e.preventDefault();
          closeWindow(focusedId);
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [registry]);
}
