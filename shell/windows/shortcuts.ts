import { useEffect } from "react";
import type { Registry } from "@shell/commands/registry";
import { execute } from "@shell/commandBar/execute";
import { getDockController } from "./layout";
import { selectFocusedWindow, useWindowsStore } from "./windowsStore";

const ARROWS = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" } as const;

/** Fraction a window grows or shrinks by per Alt+= or Alt+-. */
export const RESIZE_STEP = 0.1;

/**
 * Window keys: Alt held, no Ctrl or Meta, matched by physical key (`e.code`)
 * because Option on a Mac types other characters. Returns true when handled.
 */
export function handleWindowKey(e: KeyboardEvent): boolean {
  if (!e.altKey || e.ctrlKey || e.metaKey) return false;
  const dock = getDockController();
  const arrow = ARROWS[e.code as keyof typeof ARROWS];
  let run: (() => void) | null = null;
  if (dock) {
    if (arrow) run = e.shiftKey ? () => dock.moveFocused(arrow) : () => dock.focusDirection(arrow);
    else if (!e.shiftKey) {
      if (e.code === "Equal") run = () => dock.resizeFocused(RESIZE_STEP);
      else if (e.code === "Minus") run = () => dock.resizeFocused(-RESIZE_STEP);
      else if (e.code === "KeyM") run = () => dock.toggleMaximise();
      else if (e.code === "KeyF") run = () => dock.toggleFloat();
      else if (e.code === "BracketLeft") run = () => dock.cycleTab(-1);
      else if (e.code === "BracketRight") run = () => dock.cycleTab(1);
    }
  }
  const known = arrow || ["Equal", "Minus", "KeyM", "KeyF", "KeyD", "BracketLeft", "BracketRight"].includes(e.code);
  if (!known) return false;
  if (e.code === "KeyD" && !e.shiftKey) {
    e.preventDefault();
    const focusedId = useWindowsStore.getState().focusedId;
    if (focusedId) useWindowsStore.getState().duplicateWindow(focusedId);
    return true;
  }
  if (e.code === "KeyD" && e.shiftKey) return false;
  // Swallow the key even without a dock so Option does not type a character into the bar.
  e.preventDefault();
  run?.();
  return true;
}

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

function hasActiveDialog(): boolean {
  return document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]') !== null;
}

/**
 * Terminal-wide keys that do not belong to the command bar: Ctrl+W, Ctrl+Shift+T,
 * Ctrl+1..9, Ctrl+Left and Right, F1, the Alt window keys (also from inside the bar),
 * and Esc when focus is outside the bar and no modal dialog is open. Handlers that
 * already handled a key call preventDefault, which is skipped here.
 */
export function useGlobalKeys(registry: Registry): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (handleWindowKey(e)) return;
      const ctrl = e.ctrlKey && !e.altKey && !e.metaKey;
      if (ctrl && !e.shiftKey && (e.code === "KeyW" || e.key.toLowerCase() === "w")) {
        e.preventDefault();
        const { focusedId, closeWindow } = useWindowsStore.getState();
        if (focusedId) closeWindow(focusedId);
      } else if (ctrl && e.shiftKey && (e.code === "KeyT" || e.key.toUpperCase() === "T")) {
        e.preventDefault();
        useWindowsStore.getState().reopenLastClosed();
      } else if (ctrl && /^[1-9]$/.test(e.key)) {
        e.preventDefault();
        useWindowsStore.getState().focusByIndex(Number(e.key));
      } else if (ctrl && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        switchSubpage(registry, e.key === "ArrowRight" ? 1 : -1);
      } else if (e.key === "F1") {
        e.preventDefault();
        openHelpForFocused(registry);
      } else if (e.key === "Escape") {
        if (hasActiveDialog()) return;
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
