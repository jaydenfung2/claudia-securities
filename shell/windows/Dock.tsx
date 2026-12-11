import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  createDockview,
  type DockviewApi,
  type DockviewGroupPanel,
  type IContentRenderer,
  type ITabRenderer,
} from "dockview";
import "dockview/dist/styles/dockview.css";
import { EmptyState } from "@shared/ui";
import { useRegistry } from "@shell/registryContext";
import { WindowFrame, WindowTab } from "./WindowFrame";
import { isLayoutRecord, onLayoutChange, setDockController, type DockController, type LayoutRecord } from "./layout";
import { emitLayoutChange } from "./layoutEvents";
import { dropPosition, findNeighbour, MIN_HEIGHT, MIN_WIDTH, splitDirection, type Direction, type Rect } from "./placement";
import { takePlacement, useWindowsStore } from "./windowsStore";
import "./dock.css";

/** localStorage key of the autosaved current layout. */
export const LAYOUT_STORAGE_KEY = "pm.layout.current";
const AUTOSAVE_MS = 1000;
const FLOAT_SIZE = { width: 520, height: 340 };
const FLOAT_OFFSET = 48;

interface Mount {
  /** Unique per renderer instance: a panel's tab can be rebuilt when it moves group. */
  key: string;
  id: string;
  kind: "content" | "tab";
  element: HTMLElement;
}

const isGrid = (g: DockviewGroupPanel) => g.api.location.type === "grid";

function groupRects(api: DockviewApi): Rect[] {
  return api.groups.filter(isGrid).map((g) => {
    const r = g.element.getBoundingClientRect();
    return { id: g.id, left: r.left, top: r.top, width: r.width, height: r.height };
  });
}

function readSaved(): LayoutRecord | null {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isLayoutRecord(parsed)) return parsed;
  } catch {
    // fall through to removal
  }
  removeSaved();
  return null;
}

function removeSaved(): void {
  try {
    window.localStorage.removeItem(LAYOUT_STORAGE_KEY);
  } catch {
    // storage unavailable: nothing to remove
  }
}

function writeSaved(controller: DockController): void {
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(controller.capture()));
  } catch {
    // storage full, blocked or capture failed: autosave is best effort
  }
}

/**
 * Tiling area. The windows store owns what each window shows, Dockview owns
 * where windows are (splits, sizes, tab stacks, floating, maximise). The dock
 * mirrors store adds and removes into Dockview and Dockview focus and close
 * events back. Each window's title bar is its Dockview tab (the drag handle).
 * Tab and content are rendered with React portals so context and stores flow.
 */
export function Dock() {
  const hostRef = useRef<HTMLDivElement>(null);
  const [mounts, setMounts] = useState<Mount[]>([]);
  const count = useWindowsStore((s) => s.windows.length);
  const registry = useRegistry();

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let serial = 0;
    let applying = false;

    const track = (id: string, kind: Mount["kind"], className: string) => {
      const element = document.createElement("div");
      element.className = className;
      const key = `${kind}:${id}:${++serial}`;
      return {
        element,
        add: () => setMounts((m) => [...m, { key, id, kind, element }]),
        remove: () => setMounts((m) => m.filter((x) => x.key !== key)),
      };
    };

    const api: DockviewApi = createDockview(host, {
      theme: { name: "pm", className: "dockview-theme-pm", gap: 0 },
      singleTabMode: "fullwidth",
      floatingGroupDragHandle: "titlebar",
      createComponent: ({ id }): IContentRenderer => {
        const t = track(id, "content", "dock__panel");
        return { element: t.element, init: t.add, dispose: t.remove };
      },
      createTabComponent: ({ id }): ITabRenderer => {
        const t = track(id, "tab", "dock__tab");
        return { element: t.element, init: t.add, dispose: t.remove };
      },
    });

    const activeGroup = (): DockviewGroupPanel | undefined => {
      const id = useWindowsStore.getState().focusedId;
      return (id ? api.getPanel(id)?.group : undefined) ?? api.activeGroup;
    };

    const placeNew = (id: string) => {
      const hint = takePlacement(id);
      const ref = hint?.referenceId ? api.getPanel(hint.referenceId) : undefined;
      const base = { id, component: "window", tabComponent: "window", title: id, minimumWidth: MIN_WIDTH, minimumHeight: MIN_HEIGHT };
      if (!ref) {
        api.addPanel(base);
        return;
      }
      if (hint?.mode === "tab") {
        api.addPanel({ ...base, position: { referencePanel: ref, direction: "within" } });
        return;
      }
      // Split along the longer side. A floating reference is not split: use a grid group instead.
      let group: DockviewGroupPanel | undefined = ref.group;
      if (!isGrid(group)) group = api.groups.find(isGrid);
      if (!group) {
        api.addPanel({ ...base, position: { referencePanel: ref, direction: "within" } });
        return;
      }
      api.addPanel({
        ...base,
        position: { referenceGroup: group, direction: splitDirection(group.api.width, group.api.height) },
      });
    };

    const sync = () => {
      if (applying) return;
      const { windows, focusedId } = useWindowsStore.getState();
      const ids = new Set(windows.map((w) => w.id));
      for (const panel of [...api.panels]) if (!ids.has(panel.id)) api.removePanel(panel);
      for (const w of windows) if (!api.getPanel(w.id)) placeNew(w.id);
      if (focusedId && api.activePanel?.id !== focusedId) api.getPanel(focusedId)?.api.setActive();
    };

    const focusedPanel = () => {
      const id = useWindowsStore.getState().focusedId;
      return id ? api.getPanel(id) : undefined;
    };

    const controller: DockController = {
      capture: () => {
        const { windows, tickers, focusedId } = useWindowsStore.getState();
        return {
          version: 1,
          dock: api.toJSON(),
          windows: windows.map((w) => ({
            id: w.id,
            content: w.content,
            ticker: w.ticker,
            takesTicker: w.takesTicker,
            linkGroup: w.linkGroup,
          })),
          tickers: { ...tickers },
          focusedId,
        };
      },
      apply: (record) => {
        if (!isLayoutRecord(record)) throw new Error("Malformed layout record");
        applying = true;
        try {
          useWindowsStore.getState().load(record.windows, record.tickers, record.focusedId);
          api.fromJSON(record.dock as Parameters<DockviewApi["fromJSON"]>[0]);
        } catch (e) {
          api.clear();
          useWindowsStore.getState().reset();
          throw new Error("Layout could not be restored", { cause: e });
        } finally {
          applying = false;
        }
        sync();
        emitLayoutChange();
      },
      reset: () => {
        useWindowsStore.getState().reset();
      },
      toggleMaximise: () => {
        const panel = focusedPanel();
        if (!panel) return;
        if (api.hasMaximizedGroup()) api.exitMaximizedGroup();
        else if (isGrid(panel.group)) api.maximizeGroup(panel);
      },
      toggleFloat: () => {
        const panel = focusedPanel();
        if (!panel) return;
        if (api.hasMaximizedGroup()) api.exitMaximizedGroup();
        if (panel.group.api.location.type === "floating") {
          // Dock again: split the largest grid group along its longer side.
          const target = api.groups
            .filter(isGrid)
            .sort((a, b) => b.api.width * b.api.height - a.api.width * a.api.height)[0];
          if (!target) return;
          panel.api.moveTo({
            group: target,
            position: splitDirection(target.api.width, target.api.height) === "right" ? "right" : "bottom",
          });
        } else if (api.groups.filter(isGrid).length >= 2) {
          // Never float the last grid group: there would be nothing to dock back into.
          const n = api.groups.filter((g) => !isGrid(g)).length;
          api.addFloatingGroup(panel, { ...FLOAT_SIZE, x: FLOAT_OFFSET * (n + 1), y: FLOAT_OFFSET * (n + 1) });
        }
      },
      focusDirection: (dir: Direction) => {
        const g = activeGroup();
        if (!g || !isGrid(g)) return;
        const target = findNeighbour(groupRects(api), g.id, dir);
        const panel = target ? api.getGroup(target)?.activePanel : undefined;
        panel?.api.setActive();
      },
      moveFocused: (dir: Direction) => {
        const panel = focusedPanel();
        if (!panel || !isGrid(panel.group)) return;
        const target = findNeighbour(groupRects(api), panel.group.id, dir);
        const group = target ? api.getGroup(target) : undefined;
        if (!group) return;
        panel.api.moveTo({ group: group as DockviewGroupPanel, position: dropPosition(dir) });
        panel.api.setActive();
      },
      resizeFocused: (delta) => {
        const g = activeGroup();
        if (!g) return;
        const { width, height } = g.api;
        if (width <= 0 || height <= 0) return;
        g.api.setSize({
          width: Math.max(MIN_WIDTH, Math.round(width * (1 + delta))),
          height: Math.max(MIN_HEIGHT, Math.round(height * (1 + delta))),
        });
      },
      cycleTab: (delta) => {
        const g = activeGroup();
        if (!g || g.panels.length < 2) return;
        const at = Math.max(0, g.panels.findIndex((p) => p.id === g.activePanel?.id));
        g.panels[(at + delta + g.panels.length) % g.panels.length]?.api.setActive();
      },
    };
    setDockController(controller);

    // Restore the autosaved layout first, so a deep link opens into it (urlSync runs after).
    const saved = readSaved();
    if (saved) {
      try {
        controller.apply(saved);
      } catch {
        removeSaved();
      }
    }

    const subs = [
      api.onDidRemovePanel((p) => {
        // A move between groups removes and re-adds the panel; only a panel that is gone is closed.
        queueMicrotask(() => {
          if (!api.getPanel(p.id)) useWindowsStore.getState().closeWindow(p.id);
        });
      }),
      api.onDidActivePanelChange((e) => {
        if (e.panel && !applying) useWindowsStore.getState().focusWindow(e.panel.id);
      }),
      api.onDidLayoutChange(() => {
        if (!applying) emitLayoutChange();
      }),
      api.onDidMaximizedGroupChange(() => emitLayoutChange()),
    ];
    sync();
    const unsubscribe = useWindowsStore.subscribe(sync);

    // Autosave, debounced.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const offChange = onLayoutChange(() => {
      clearTimeout(timer);
      timer = setTimeout(() => writeSaved(controller), AUTOSAVE_MS);
    });

    return () => {
      clearTimeout(timer);
      offChange();
      unsubscribe();
      for (const s of subs) s.dispose();
      setDockController(null);
      api.dispose();
    };
  }, []);

  return (
    <div className="dock">
      <div ref={hostRef} className="dock__host" />
      {count === 0 && (
        <div className="dock__empty">
          <EmptyState>
            {registry.list().length === 0
              ? "No features yet. Type HELP in the command bar to see what the terminal can do."
              : "No windows open. Type a command, or HELP for the list."}
          </EmptyState>
        </div>
      )}
      {mounts.map((m) =>
        createPortal(m.kind === "tab" ? <WindowTab id={m.id} /> : <WindowFrame id={m.id} />, m.element, m.key),
      )}
    </div>
  );
}
