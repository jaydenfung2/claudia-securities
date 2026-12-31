import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  createDockview,
  type DockviewApi,
  type DockviewGroupPanel,
  type IContentRenderer,
  type IDockviewPanel,
  type IHeaderActionsRenderer,
  type ITabRenderer,
} from "dockview";
import "dockview/dist/styles/dockview.css";
import { useThemeStore } from "@shared/theme";
import { EmptyState } from "@shared/ui";
import { broadcastTheme, broadcastTicker, popOutWindow, subscribeSync } from "@shell/popout/syncChannel";
import { useRegistry } from "@shell/registryContext";
import { DockActionsContext, type DockActions, type TabMenuState } from "./dockActions";
import { GroupHeaderActions } from "./GroupHeaderActions";
import { TabContextMenu } from "./TabContextMenu";
import { titleParts, WindowFrame, WindowTab } from "./WindowFrame";
import { isLayoutRecord, setDockController, type DockController } from "./layout";
import { restoreLocal, startLayoutSync } from "./layoutSync";
import { emitLayoutChange } from "./layoutEvents";
import { dropPosition, findNeighbour, MIN_HEIGHT, MIN_WIDTH, splitDirection, type Direction, type Rect } from "./placement";
import { takePlacement, useWindowsStore, type LinkGroup } from "./windowsStore";
import "./dock.css";

const FLOAT_SIZE = { width: 520, height: 340 };
const FLOAT_OFFSET = 48;

type Mount =
  | { key: string; id: string; kind: "content" | "tab"; element: HTMLElement }
  | { key: string; groupId: string; kind: "headerActions"; group: DockviewGroupPanel; element: HTMLElement };

const isGrid = (g: DockviewGroupPanel) => g.api.location.type === "grid";

function groupRects(api: DockviewApi): Rect[] {
  return api.groups.filter(isGrid).map((g) => {
    const r = g.element.getBoundingClientRect();
    return { id: g.id, left: r.left, top: r.top, width: r.width, height: r.height };
  });
}

function panelTitle(panel: IDockviewPanel | undefined): string {
  if (!panel) return "Floating";
  const win = useWindowsStore.getState().windows.find((w) => w.id === panel.id);
  if (!win) return panel.title || "Floating";
  const { main, detail } = titleParts(win);
  return [...main, ...detail].filter(Boolean).join(" ") || "Floating";
}

/**
 * Tiling area. The windows store owns what each window shows, Dockview owns
 * where windows are (splits, sizes, tab stacks, floating, maximise). Uses
 * pointer-event DnD so Tauri 2's WebView2/WKWebView never hijacks tab drags.
 */
export function Dock() {
  const hostRef = useRef<HTMLDivElement>(null);
  const [mounts, setMounts] = useState<Mount[]>([]);
  const [dockApi, setDockApi] = useState<DockviewApi | null>(null);
  const [dockActions, setDockActions] = useState<DockActions | null>(null);
  const [tabMenu, setTabMenu] = useState<TabMenuState | null>(null);
  const count = useWindowsStore((s) => s.windows.length);
  const registry = useRegistry();

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let serial = 0;
    let applying = false;
    let applyingRemote = false;

    const trackPanel = (id: string, kind: "content" | "tab", className: string) => {
      const element = document.createElement("div");
      element.className = className;
      const key = `${kind}:${id}:${++serial}`;
      return {
        element,
        add: () => setMounts((m) => [...m, { key, id, kind, element }]),
        remove: () => setMounts((m) => m.filter((x) => x.key !== key)),
      };
    };

    const trackHeaderActions = (group: DockviewGroupPanel) => {
      const element = document.createElement("div");
      element.className = "dock__header-actions";
      const key = `headerActions:${group.id}:${++serial}`;
      return {
        element,
        add: () => setMounts((m) => [...m, { key, groupId: group.id, kind: "headerActions", group, element }]),
        remove: () => setMounts((m) => m.filter((x) => x.key !== key)),
      };
    };

    const api: DockviewApi = createDockview(host, {
      theme: {
        name: "pm",
        className: "dockview-theme-pm",
        gap: 0,
        tabAnimation: "smooth",
        dndTabIndicator: "line",
      },
      singleTabMode: "default",
      floatingGroupDragHandle: "titlebar",
      dndStrategy: "pointer",
      createComponent: ({ id }): IContentRenderer => {
        const t = trackPanel(id, "content", "dock__panel");
        return { element: t.element, init: t.add, dispose: t.remove };
      },
      createTabComponent: ({ id }): ITabRenderer => {
        const t = trackPanel(id, "tab", "dock__tab");
        return { element: t.element, init: t.add, dispose: t.remove };
      },
      createRightHeaderActionComponent: (group): IHeaderActionsRenderer => {
        const t = trackHeaderActions(group);
        return { element: t.element, init: t.add, dispose: t.remove };
      },
    });
    setDockApi(api);

    const activeGroup = (): DockviewGroupPanel | undefined => {
      const id = useWindowsStore.getState().focusedId;
      return (id ? api.getPanel(id)?.group : undefined) ?? api.activeGroup;
    };

    const placeNew = (id: string) => {
      const hint = takePlacement(id);
      const ref = hint?.referenceId ? api.getPanel(hint.referenceId) : undefined;
      const base = { id, component: "window", tabComponent: "window", title: id, minimumWidth: MIN_WIDTH, minimumHeight: MIN_HEIGHT };
      if ((hint?.mode ?? "tab") === "tab") {
        if (ref) {
          api.addPanel({ ...base, position: { referencePanel: ref, direction: "within" } });
          return;
        }
        const targetGroup = api.activeGroup ?? api.groups.find(isGrid);
        if (targetGroup) {
          api.addPanel({ ...base, position: { referenceGroup: targetGroup, direction: "within" } });
          return;
        }
        api.addPanel(base);
        return;
      }
      if (!ref) {
        api.addPanel(base);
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

    const toggleFloatPanel = (panel: IDockviewPanel | undefined) => {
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
      } else if (api.panels.length >= 2) {
        // Allow floating whenever at least two panels exist (including two tabs in one group).
        const n = api.groups.filter((g) => !isGrid(g)).length;
        api.addFloatingGroup(panel, { ...FLOAT_SIZE, x: FLOAT_OFFSET * (n + 1), y: FLOAT_OFFSET * (n + 1) });
      }
      syncFloatingTitlebars();
    };

    const toggleMaximisePanel = (panel: IDockviewPanel | undefined) => {
      if (!panel) return;
      if (api.hasMaximizedGroup()) api.exitMaximizedGroup();
      else if (isGrid(panel.group)) api.maximizeGroup(panel);
    };

    /** Decorate Dockview's floating drag bar with the active title and a Dock-back button. */
    const syncFloatingTitlebars = () => {
      for (const g of api.groups) {
        if (g.api.location.type !== "floating") continue;
        const container = g.element.closest(".dv-resize-container");
        const bar = container?.querySelector<HTMLElement>(":scope > .dv-floating-titlebar");
        if (!bar) continue;
        bar.title = "Drag to move · Shift+drag to dock";
        let label = bar.querySelector<HTMLElement>(".dock__float-label");
        if (!label) {
          bar.textContent = "";
          const grip = document.createElement("span");
          grip.className = "dock__float-grip";
          grip.setAttribute("aria-hidden", "true");
          label = document.createElement("span");
          label.className = "dock__float-label";
          const hint = document.createElement("span");
          hint.className = "dock__float-hint muted";
          hint.textContent = "drag · Shift+drag to dock";
          const dockBtn = document.createElement("button");
          dockBtn.type = "button";
          dockBtn.className = "dock__float-dock";
          dockBtn.textContent = "Dock";
          dockBtn.setAttribute("aria-label", "Dock floating group");
          dockBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
          dockBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            const current = g.activePanel ?? g.panels[0];
            toggleFloatPanel(current);
          });
          bar.append(grip, label, hint, dockBtn);
        }
        const nextText = panelTitle(g.activePanel ?? g.panels[0]);
        if (label.textContent !== nextText) label.textContent = nextText;
      }
    };

    const sync = () => {
      if (applying) return;
      const { windows, focusedId } = useWindowsStore.getState();
      const ids = new Set(windows.map((w) => w.id));
      for (const panel of [...api.panels]) if (!ids.has(panel.id)) api.removePanel(panel);
      for (const w of windows) if (!api.getPanel(w.id)) placeNew(w.id);
      if (focusedId && api.activePanel?.id !== focusedId) api.getPanel(focusedId)?.api.setActive();
      syncFloatingTitlebars();
    };

    const focusedPanel = () => {
      const id = useWindowsStore.getState().focusedId;
      return id ? api.getPanel(id) : undefined;
    };

    const actions: DockActions = {
      openTabMenu: (windowId, x, y) => setTabMenu({ windowId, x, y }),
      toggleMaximiseGroup: (windowId) => {
        const panel = windowId ? api.getPanel(windowId) : focusedPanel();
        toggleMaximisePanel(panel);
      },
      toggleFloatWindow: (windowId) => {
        toggleFloatPanel(api.getPanel(windowId));
      },
      closeOthers: (windowId) => {
        const panel = api.getPanel(windowId);
        if (!panel) return;
        const others = panel.group.panels.filter((p) => p.id !== windowId).map((p) => p.id);
        for (const id of others) useWindowsStore.getState().closeWindow(id);
      },
      closeRight: (windowId) => {
        const panel = api.getPanel(windowId);
        if (!panel) return;
        const panels = panel.group.panels;
        const idx = panels.findIndex((p) => p.id === windowId);
        if (idx < 0) return;
        for (const p of panels.slice(idx + 1).map((x) => x.id)) useWindowsStore.getState().closeWindow(p);
      },
      closeGroup: (groupId) => {
        const group = api.getGroup(groupId);
        if (!group) return;
        for (const p of [...group.panels].map((x) => x.id)) useWindowsStore.getState().closeWindow(p);
      },
      popOut: (windowId) => {
        const win = useWindowsStore.getState().windows.find((w) => w.id === windowId);
        if (!win) return;
        void popOutWindow(win, {
          theme: useThemeStore.getState().name,
          onPoppedOut: () => useWindowsStore.getState().closeWindow(windowId),
        });
      },
      getPanelInfo: (windowId) => {
        const panel = api.getPanel(windowId);
        if (!panel) return { isFloating: false, canFloat: false, isMaximized: false, hasOthers: false, hasRight: false };
        const isFloating = panel.group.api.location.type === "floating";
        const idx = panel.group.panels.findIndex((p) => p.id === windowId);
        return {
          isFloating,
          canFloat: isFloating || api.panels.length >= 2,
          isMaximized: panel.group.api.isMaximized(),
          hasOthers: panel.group.panels.length > 1,
          hasRight: idx >= 0 && idx < panel.group.panels.length - 1,
        };
      },
    };
    setDockActions(actions);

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
      toggleMaximise: () => toggleMaximisePanel(focusedPanel()),
      toggleFloat: () => toggleFloatPanel(focusedPanel()),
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
    restoreLocal(controller);

    const subs = [
      api.onDidRemovePanel((p) => {
        // A move between groups removes and re-adds the panel; only a panel that is gone is closed.
        queueMicrotask(() => {
          if (!api.getPanel(p.id)) useWindowsStore.getState().closeWindow(p.id);
        });
      }),
      api.onDidActivePanelChange((e) => {
        if (e.panel && !applying) useWindowsStore.getState().focusWindow(e.panel.id);
        syncFloatingTitlebars();
      }),
      api.onDidLayoutChange(() => {
        syncFloatingTitlebars();
        if (!applying) emitLayoutChange();
      }),
      api.onDidMaximizedGroupChange(() => emitLayoutChange()),
    ];
    sync();

    let prevTickers = useWindowsStore.getState().tickers;
    const unsubscribe = useWindowsStore.subscribe((state) => {
      sync();
      if (!applyingRemote && state.tickers !== prevTickers) {
        for (const g of [1, 2, 3, 4] as LinkGroup[]) {
          const next = state.tickers[g];
          if (next && next !== prevTickers[g]) broadcastTicker(g, next);
        }
      }
      prevTickers = state.tickers;
    });

    let prevTheme = useThemeStore.getState().name;
    const unsubTheme = useThemeStore.subscribe((state) => {
      if (!applyingRemote && state.name !== prevTheme) broadcastTheme(state.name);
      prevTheme = state.name;
    });

    const unsubSync = subscribeSync((msg) => {
      applyingRemote = true;
      try {
        if (msg.type === "ticker-change") {
          useWindowsStore.getState().applyRemoteTicker(msg.linkGroup, msg.ticker);
        } else if (msg.type === "theme-change") {
          useThemeStore.getState().setTheme(msg.theme);
        } else if (msg.type === "dock-back") {
          useWindowsStore.getState().restorePopout(msg.window);
        }
      } finally {
        applyingRemote = false;
      }
    });

    // Autosave to the browser and the server, and pick up a newer server copy.
    const stopSync = startLayoutSync(controller);

    return () => {
      unsubSync();
      unsubTheme();
      stopSync();
      unsubscribe();
      for (const s of subs) s.dispose();
      setDockController(null);
      setDockActions(null);
      setDockApi(null);
      api.dispose();
    };
  }, []);

  return (
    <DockActionsContext.Provider value={dockActions}>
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
        {mounts.map((m) => {
          if (m.kind === "headerActions") {
            return dockApi ? createPortal(<GroupHeaderActions group={m.group} api={dockApi} />, m.element, m.key) : null;
          }
          return createPortal(m.kind === "tab" ? <WindowTab id={m.id} /> : <WindowFrame id={m.id} />, m.element, m.key);
        })}
        {tabMenu && <TabContextMenu menu={tabMenu} onClose={() => setTabMenu(null)} />}
      </div>
    </DockActionsContext.Provider>
  );
}
