import { create } from "zustand";
import type { LinkGroup, OpenMode, WindowContent, WindowState } from "./windowTypes";

export type { LinkGroup, OpenMode, WindowContent, WindowState };

export interface OpenWindowSpec {
  content: WindowContent;
  ticker?: string | null;
  takesTicker?: boolean;
  /** Placement hint. Defaults to "tab". */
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

const CLOSED_HISTORY_LIMIT = 10;

function cloneContent(c: WindowContent): WindowContent {
  return c.kind === "open" ? { ...c, options: { ...c.options } } : { ...c };
}

function cloneWindow(w: WindowState): WindowState {
  return { ...w, content: cloneContent(w.content) };
}

interface WindowsState {
  /** Windows in creation order, which is the order of Ctrl+1 to 9. */
  windows: WindowState[];
  focusedId: string | null;
  /** Active ticker per link group. Index 0 is the group-less default. */
  tickers: Record<LinkGroup, string | null>;
  /** Recently closed windows (ring buffer, newest last, capped at 10). */
  closedHistory: WindowState[];
  /** Incremented by REFRESH to remount and reload all open windows. */
  refreshEpoch: number;
  refreshAllWindows: () => void;
  openWindow: (spec: OpenWindowSpec) => string;
  closeWindow: (id: string) => void;
  /** Re-open the most recently closed window. Returns its new id, or null if empty. */
  reopenLastClosed: () => string | null;
  /** Clone a window into a new split beside it. Returns the new id, or null if missing. */
  duplicateWindow: (id: string) => string | null;
  /** Restore a popped-out window back into the terminal dock. Returns its id. */
  restorePopout: (win: WindowState) => string;
  focusWindow: (id: string) => void;
  focusByIndex: (n: number) => void;
  cycleLinkGroup: (id: string) => void;
  setLinkGroup: (id: string, linkGroup: LinkGroup) => void;
  setSubpage: (id: string, subpage: string) => void;
  /** Merges a patch into an open window's options (null removes a key). */
  setOptions: (id: string, patch: Record<string, string | null>) => void;
  /** Replace a window's content, e.g. a menu choosing a sub-page. */
  navigate: (id: string, content: WindowContent) => void;
  /** Set the active ticker of the focused window's link group. */
  setActiveTicker: (ticker: string) => void;
  /** Apply a ticker update received from another window via syncChannel. */
  applyRemoteTicker: (linkGroup: LinkGroup, ticker: string) => void;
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
  closedHistory: [],
  refreshEpoch: 0,

  refreshAllWindows: () => set((s) => ({ refreshEpoch: s.refreshEpoch + 1 })),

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
    pendingPlacements.set(id, { mode: spec.mode === "split" ? "split" : "tab", referenceId: focused?.id ?? null });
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
    const { windows, focusedId, closedHistory } = get();
    const idx = windows.findIndex((w) => w.id === id);
    if (idx < 0) return;
    const closed = windows[idx]!;
    pendingPlacements.delete(id);
    const next = windows.filter((w) => w.id !== id);
    let nextFocus = focusedId;
    if (focusedId === id) nextFocus = (next[idx] ?? next[idx - 1] ?? null)?.id ?? null;
    const nextHistory = [...closedHistory, cloneWindow(closed)].slice(-CLOSED_HISTORY_LIMIT);
    set({ windows: next, focusedId: nextFocus, closedHistory: nextHistory });
  },

  reopenLastClosed: () => {
    const { windows, focusedId, tickers, closedHistory } = get();
    if (closedHistory.length === 0) return null;
    const last = closedHistory[closedHistory.length - 1]!;
    const id = `w${++counter}`;
    const groupTicker = last.linkGroup === 0 ? null : tickers[last.linkGroup];
    const restored: WindowState = {
      id,
      content: cloneContent(last.content),
      takesTicker: last.takesTicker,
      linkGroup: last.linkGroup,
      ticker: last.takesTicker ? (groupTicker ?? last.ticker) : null,
    };
    pendingPlacements.set(id, { mode: "tab", referenceId: focusedId ?? null });
    set({
      windows: [...windows, restored],
      focusedId: id,
      closedHistory: closedHistory.slice(0, -1),
    });
    return id;
  },

  duplicateWindow: (id) => {
    const { windows } = get();
    const source = windows.find((w) => w.id === id);
    if (!source) return null;
    const newId = `w${++counter}`;
    const copy: WindowState = {
      id: newId,
      content: cloneContent(source.content),
      ticker: source.ticker,
      takesTicker: source.takesTicker,
      linkGroup: source.linkGroup,
    };
    pendingPlacements.set(newId, { mode: "split", referenceId: source.id });
    set({ windows: [...windows, copy], focusedId: newId });
    return newId;
  },

  restorePopout: (win) => {
    const { windows, focusedId, tickers } = get();
    const match = /^w(\d+)$/.exec(win.id);
    if (match) counter = Math.max(counter, Number(match[1]));
    const id = windows.some((w) => w.id === win.id) ? `w${++counter}` : win.id;
    const restored: WindowState = {
      id,
      content: cloneContent(win.content),
      takesTicker: win.takesTicker,
      linkGroup: win.linkGroup,
      ticker: win.takesTicker ? win.ticker : null,
    };
    pendingPlacements.set(id, { mode: "tab", referenceId: focusedId ?? null });
    let next = [...windows, restored];
    const nextTickers = { ...tickers };
    if (restored.ticker && restored.linkGroup !== 0) {
      nextTickers[restored.linkGroup] = restored.ticker;
      next = applyTicker(next, restored.linkGroup, restored.ticker, null);
    }
    set({ windows: next, focusedId: id, tickers: nextTickers });
    return id;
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

  setLinkGroup: (id, linkGroup) => {
    const { windows, tickers } = get();
    const groupTicker = linkGroup === 0 ? null : tickers[linkGroup];
    set({
      windows: windows.map((w) => {
        if (w.id !== id) return w;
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

  applyRemoteTicker: (linkGroup, ticker) => {
    if (linkGroup === 0) return;
    const { windows, tickers } = get();
    set({ tickers: { ...tickers, [linkGroup]: ticker }, windows: applyTicker(windows, linkGroup, ticker, null) });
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
    set({ windows: [], focusedId: null, tickers: { ...NO_TICKERS }, closedHistory: [] });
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
