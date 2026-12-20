import { subscribeLayoutChange } from "./layoutEvents";
import { useWindowsStore, type LinkGroup, type WindowContent } from "./windowsStore";

export const LAYOUT_VERSION = 1;

export interface LayoutWindow {
  id: string;
  content: WindowContent;
  ticker: string | null;
  takesTicker: boolean;
  linkGroup: LinkGroup;
}

export interface LayoutRecord {
  version: 1;
  /** Dockview's toJSON(). */
  dock: unknown;
  windows: LayoutWindow[];
  tickers: Record<LinkGroup, string | null>;
  focusedId: string | null;
}

export interface DockController {
  capture(): LayoutRecord;
  /** Replaces all windows. A malformed record throws an Error. */
  apply(record: LayoutRecord): void;
  /** Closes all windows. */
  reset(): void;
  toggleMaximise(): void;
  toggleFloat(): void;
  focusDirection(dir: "left" | "right" | "up" | "down"): void;
  moveFocused(dir: "left" | "right" | "up" | "down"): void;
  /** Grow (positive) or shrink (negative) the focused group by a fraction of its size, e.g. 0.1. */
  resizeFocused(delta: number): void;
  cycleTab(delta: number): void;
}

let controller: DockController | null = null;

export function setDockController(c: DockController | null): void {
  controller = c;
}

export function getDockController(): DockController | null {
  return controller;
}

/** Fires (not debounced) after any layout or window-content change. Returns unsubscribe. */
export function onLayoutChange(cb: () => void): () => void {
  const offDock = subscribeLayoutChange(cb);
  const offStore = useWindowsStore.subscribe((s, prev) => {
    if (s.windows !== prev.windows || s.tickers !== prev.tickers || s.focusedId !== prev.focusedId) cb();
  });
  return () => {
    offDock();
    offStore();
  };
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isStringOrNull = (x: unknown): x is string | null => x === null || typeof x === "string";

function isContent(x: unknown): x is WindowContent {
  if (!isObject(x)) return false;
  switch (x.kind) {
    case "open":
      return (
        typeof x.command === "string" &&
        typeof x.subpage === "string" &&
        isObject(x.options) &&
        Object.values(x.options).every((v) => typeof v === "string")
      );
    case "menu":
      return isStringOrNull(x.command) && (x.group === undefined || typeof x.group === "string");
    case "go":
      return true;
    case "help":
      return isStringOrNull(x.command);
    case "search":
      return typeof x.text === "string";
    case "layouts":
      return true;
    default:
      return false;
  }
}

function isLayoutWindow(x: unknown): x is LayoutWindow {
  return (
    isObject(x) &&
    typeof x.id === "string" &&
    x.id !== "" &&
    isContent(x.content) &&
    isStringOrNull(x.ticker) &&
    typeof x.takesTicker === "boolean" &&
    typeof x.linkGroup === "number" &&
    [0, 1, 2, 3, 4].includes(x.linkGroup)
  );
}

export function isLayoutRecord(x: unknown): x is LayoutRecord {
  if (!isObject(x) || x.version !== LAYOUT_VERSION) return false;
  if (!isObject(x.dock)) return false;
  if (!Array.isArray(x.windows) || !x.windows.every(isLayoutWindow)) return false;
  if (new Set(x.windows.map((w: LayoutWindow) => w.id)).size !== x.windows.length) return false;
  const t = x.tickers;
  if (!isObject(t) || !([0, 1, 2, 3, 4] as const).every((g) => isStringOrNull(t[g]))) return false;
  return isStringOrNull(x.focusedId);
}
