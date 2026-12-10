import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createDockview, type DockviewApi, type IContentRenderer } from "dockview";
import "dockview/dist/styles/dockview.css";
import { EmptyState } from "@shared/ui";
import { useRegistry } from "@shell/registryContext";
import { WindowFrame } from "./WindowFrame";
import { useWindowsStore } from "./windowsStore";
import "./dock.css";

interface Mount {
  id: string;
  element: HTMLElement;
}

/**
 * Tiling area. The windows store is the source of truth: this component mirrors
 * it into Dockview (one panel per group, tab header hidden, no floating) and
 * mirrors Dockview's focus and close events back. Window content is rendered
 * into each panel with a React portal so context and stores flow through.
 */
export function Dock() {
  const hostRef = useRef<HTMLDivElement>(null);
  const [mounts, setMounts] = useState<Mount[]>([]);
  const count = useWindowsStore((s) => s.windows.length);
  const registry = useRegistry();

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const api: DockviewApi = createDockview(host, {
      theme: { name: "pm", className: "dockview-theme-pm", gap: 0 },
      disableFloatingGroups: true,
      disableDnd: true,
      createComponent: ({ id }): IContentRenderer => {
        const element = document.createElement("div");
        element.className = "dock__panel";
        return {
          element,
          init: () => setMounts((m) => [...m, { id, element }]),
          dispose: () => setMounts((m) => m.filter((x) => x.id !== id)),
        };
      },
    });

    const sync = () => {
      const { windows, focusedId } = useWindowsStore.getState();
      const ids = new Set(windows.map((w) => w.id));
      for (const panel of [...api.panels]) if (!ids.has(panel.id)) api.removePanel(panel);
      for (const w of windows) {
        if (api.getPanel(w.id)) continue;
        const open = api.panels.length;
        const ref = api.activePanel;
        const panel = api.addPanel({
          id: w.id,
          component: "window",
          title: w.id,
          ...(ref ? { position: { referencePanel: ref, direction: open % 2 === 1 ? "right" : "below" } } : {}),
        });
        panel.group.header.hidden = true;
      }
      if (focusedId && api.activePanel?.id !== focusedId) api.getPanel(focusedId)?.api.setActive();
    };

    const subs = [
      api.onDidRemovePanel((p) => useWindowsStore.getState().closeWindow(p.id)),
      api.onDidActivePanelChange((e) => {
        if (e.panel) useWindowsStore.getState().focusWindow(e.panel.id);
      }),
    ];
    sync();
    const unsubscribe = useWindowsStore.subscribe(sync);

    return () => {
      unsubscribe();
      for (const s of subs) s.dispose();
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
      {mounts.map((m) => createPortal(<WindowFrame id={m.id} />, m.element, m.id))}
    </div>
  );
}
