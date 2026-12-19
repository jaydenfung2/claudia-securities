import { create } from "zustand";

/** 0 is "no link group", 1 to 4 are the colour groups. */
export type LinkGroup = 0 | 1 | 2 | 3 | 4;

export type WindowContent =
  | { kind: "open"; command: string; subpage: string; options: Record<string, string> }
  | { kind: "menu"; command: string }
  | { kind: "help"; command: string | null }
  | { kind: "search"; text: string }
  | { kind: "layouts" };

export interface WindowState {
  id: string;
  content: WindowContent;
  /** Ticker the window shows. Always null when the window cannot take one. */
  ticker: string | null;
  /** True when the manifest accepts a ticker, so group changes apply to it. */
  takesTicker: boolean;
  linkGroup: LinkGroup;
}

/** Where a new window goes: split the focused window, join its tab group, or take its place. */
export type OpenMode = "split" | "tab" | "replace";

export interface OpenWindowSpec {
  content: WindowContent;
  ticker?: string | null;
  takesTicker?: boolean;
  /** Placement hint. Defaults to "split". */
  mode?: OpenMode;
}

/** What the dock needs to place a freshly opened window. Transient, never persisted. */
export interface PlacementHint {
  mode: "split" | "tab";
  /** The window that was focused when this one opened, or null when there was none. */
  referenceId: string | null;
}

const pendingPlacements = new Map<string, PlacementHint>();

/** Read and clear the placement hint of a new window. Called once by the dock. */
export function takePlacement(id: string): PlacementHint | undefined {
  const hint = pendingPlacements.get(id);
  pendingPlacements.delete(id);
  return hint;
}

interface WindowsState {
  /** Windows in creation order, which is the order of Ctrl+1 to 9. */
  windows: WindowState[];
  focusedId: string | null;
  /** Active ticker per link group. Index 0 is the group-less default. */
  tickers: Record<LinkGroup, string | null>;
  openWindow: (spec: OpenWindowSpec) => string;
  closeWindow: (id: string) => void;
  focusWindow: (id: string) => void;
  focusByIndex: (n: number) => void;
  cycleLinkGroup: (id: string) => void;
  setSubpage: (id: string, subpage: string) => void;
  /** Merges a patch into an open window's options (null removes a key). */
  setOptions: (id: string, patch: Record<string, string | null>) => void;
  /** Replace a window's content, e.g. a menu choosing a sub-page. */
  navigate: (id: string, content: WindowContent) => void;
  /** Set the active ticker of the focused window's link group. */
  setActiveTicker: (ticker: string) => void;
  /** Clear the active ticker of the focused window's link group. */
  clearActiveTicker: () => void;
  /** Replace every window, e.g. when a saved layout is restored. */
  load: (windows: WindowState[], tickers: Record<LinkGroup, string | null>, focusedId: string | null) => void;
  reset: () => void;
}

let counter = 0;
const NO_TICKERS: Record<LinkGroup, string | null> = { 0: null, 1: null, 2: null, 3: null, 4: null };

/** Apply `ticker` to the windows that follow group `g` (or only `onlyId` for group 0). */
function applyTicker(windows: WindowState[], g: LinkGroup, ticker: string, onlyId: string | null): WindowState[] {
  return windows.map((w) => {
    if (!w.takesTicker) return w;
    const follows = g === 0 ? w.id === onlyId : w.linkGroup === g;
    return follows ? { ...w, ticker } : w;
  });
}

export const useWindowsStore = create<WindowsState>()((set, get) => ({
  windows: [],
  focusedId: null,
  tickers: { ...NO_TICKERS },

  openWindow: (spec) => {
    const { windows, focusedId, tickers } = get();
    const focused = windows.find((w) => w.id === focusedId);
    const linkGroup = focused?.linkGroup ?? 0;
    const takesTicker = spec.takesTicker ?? false;
    const ticker = takesTicker ? (spec.ticker ?? null) : null;

    if (spec.mode === "replace" && focused) {
      // Same id, position and link group; only the content and ticker change.
      const replaced: WindowState = { ...focused, content: spec.content, ticker, takesTicker };
      let next = windows.map((w) => (w.id === focused.id ? replaced : w));
      const nextTickers = { ...tickers };
      if (ticker) {
        nextTickers[linkGroup] = ticker;
        if (linkGroup !== 0) next = applyTicker(next, linkGroup, ticker, null);
      }
      set({ windows: next, tickers: nextTickers });
      return focused.id;
    }

    const id = `w${++counter}`;
    const created: WindowState = { id, content: spec.content, ticker, takesTicker, linkGroup };
    pendingPlacements.set(id, { mode: spec.mode === "tab" ? "tab" : "split", referenceId: focused?.id ?? null });
    let next = [...windows, created];
    const nextTickers = { ...tickers };
    if (ticker) {
      nextTickers[linkGroup] = ticker;
      if (linkGroup !== 0) next = applyTicker(next, linkGroup, ticker, null);
    }
    set({ windows: next, focusedId: id, tickers: nextTickers });
    return id;
  },

  closeWindow: (id) => {
    const { windows, focusedId } = get();
    const idx = windows.findIndex((w) => w.id === id);
    if (idx < 0) return;
    pendingPlacements.delete(id);
    const next = windows.filter((w) => w.id !== id);
    let nextFocus = focusedId;
    if (focusedId === id) nextFocus = (next[idx] ?? next[idx - 1] ?? null)?.id ?? null;
    set({ windows: next, focusedId: nextFocus });
  },

  focusWindow: (id) => {
    if (get().focusedId !== id && get().windows.some((w) => w.id === id)) set({ focusedId: id });
  },

  focusByIndex: (n) => {
    const w = get().windows[n - 1];
    if (w) set({ focusedId: w.id });
  },

  cycleLinkGroup: (id) => {
    const { windows, tickers } = get();
    set({
      windows: windows.map((w) => {
        if (w.id !== id) return w;
        const linkGroup = ((w.linkGroup + 1) % 5) as LinkGroup;
        // Joining a group adopts that group's ticker.
        const groupTicker = linkGroup === 0 ? null : tickers[linkGroup];
        return { ...w, linkGroup, ticker: w.takesTicker && groupTicker ? groupTicker : w.ticker };
      }),
    });
  },

  setSubpage: (id, subpage) =>
    set({
      windows: get().windows.map((w) =>
        w.id === id && w.content.kind === "open" ? { ...w, content: { ...w.content, subpage } } : w,
      ),
    }),

  setOptions: (id, patch) =>
    set({
      windows: get().windows.map((w) => {
        if (w.id !== id || w.content.kind !== "open") return w;
        const options = { ...w.content.options };
        for (const [k, v] of Object.entries(patch)) {
          if (v === null) delete options[k];
          else options[k] = v;
        }
        return { ...w, content: { ...w.content, options } };
      }),
    }),

  navigate: (id, content) =>
    set({ windows: get().windows.map((w) => (w.id === id ? { ...w, content } : w)) }),

  setActiveTicker: (ticker) => {
    const { windows, focusedId, tickers } = get();
    const g = windows.find((w) => w.id === focusedId)?.linkGroup ?? 0;
    set({ tickers: { ...tickers, [g]: ticker }, windows: applyTicker(windows, g, ticker, focusedId) });
  },

  clearActiveTicker: () => {
    const { windows, focusedId, tickers } = get();
    const g = windows.find((w) => w.id === focusedId)?.linkGroup ?? 0;
    set({ tickers: { ...tickers, [g]: null } });
  },

  load: (windows, tickers, focusedId) => {
    // New ids must never collide with restored ones.
    for (const w of windows) {
      const n = /^w(\d+)$/.exec(w.id);
      if (n) counter = Math.max(counter, Number(n[1]));
    }
    pendingPlacements.clear();
    const focus = windows.some((w) => w.id === focusedId) ? focusedId : (windows[windows.length - 1]?.id ?? null);
    set({ windows: windows.map((w) => ({ ...w })), tickers: { ...NO_TICKERS, ...tickers }, focusedId: focus });
  },

  reset: () => {
    pendingPlacements.clear();
    set({ windows: [], focusedId: null, tickers: { ...NO_TICKERS } });
  },
}));

/** Active ticker of the focused window's link group. */
export function selectActiveTicker(s: Pick<WindowsState, "windows" | "focusedId" | "tickers">): string | null {
  const g = s.windows.find((w) => w.id === s.focusedId)?.linkGroup ?? 0;
  return s.tickers[g];
}

export function selectFocusedWindow(s: Pick<WindowsState, "windows" | "focusedId">): WindowState | null {
  return s.windows.find((w) => w.id === s.focusedId) ?? null;
}
