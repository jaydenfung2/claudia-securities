import { create } from "zustand";

/** 0 is "no link group", 1 to 4 are the colour groups. */
export type LinkGroup = 0 | 1 | 2 | 3 | 4;

export type WindowContent =
  | { kind: "open"; command: string; subpage: string; options: Record<string, string> }
  | { kind: "menu"; command: string }
  | { kind: "help"; command: string | null }
  | { kind: "search"; text: string };

export interface WindowState {
  id: string;
  content: WindowContent;
  /** Ticker the window shows. Always null when the window cannot take one. */
  ticker: string | null;
  /** True when the manifest accepts a ticker, so group changes apply to it. */
  takesTicker: boolean;
  linkGroup: LinkGroup;
}

export interface OpenWindowSpec {
  content: WindowContent;
  ticker?: string | null;
  takesTicker?: boolean;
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
    const id = `w${++counter}`;
    const linkGroup = windows.find((w) => w.id === focusedId)?.linkGroup ?? 0;
    const takesTicker = spec.takesTicker ?? false;
    const ticker = takesTicker ? (spec.ticker ?? null) : null;
    const created: WindowState = { id, content: spec.content, ticker, takesTicker, linkGroup };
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

  reset: () => set({ windows: [], focusedId: null, tickers: { ...NO_TICKERS } }),
}));

/** Active ticker of the focused window's link group. */
export function selectActiveTicker(s: Pick<WindowsState, "windows" | "focusedId" | "tickers">): string | null {
  const g = s.windows.find((w) => w.id === s.focusedId)?.linkGroup ?? 0;
  return s.tickers[g];
}

export function selectFocusedWindow(s: Pick<WindowsState, "windows" | "focusedId">): WindowState | null {
  return s.windows.find((w) => w.id === s.focusedId) ?? null;
}
