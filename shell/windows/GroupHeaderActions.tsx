import { useEffect, useState } from "react";
import type { DockviewApi, DockviewGroupPanel } from "dockview";
import { formatClock } from "@shell/clock";
import { useDockActions } from "./dockActions";
import { useUpdatedStore } from "./WindowFrame";
import { useWindowsStore } from "./windowsStore";

interface GroupSnapshot {
  activeId: string | null;
  isFloating: boolean;
  isMaximized: boolean;
  canFloat: boolean;
}

function readSnapshot(group: DockviewGroupPanel, api: DockviewApi): GroupSnapshot {
  const isFloating = group.api.location.type === "floating";
  return {
    activeId: group.activePanel?.id ?? null,
    isFloating,
    isMaximized: group.api.isMaximized(),
    canFloat: isFloating || api.panels.length >= 2,
  };
}

/**
 * Right-side group header controls rendered via Dockview's
 * `createRightHeaderActionComponent`. Keeping these outside `.dv-tab` keeps
 * tab widths stable and prevents controls from fighting tab drag gestures.
 */
export function GroupHeaderActions({ group, api }: { group: DockviewGroupPanel; api: DockviewApi }) {
  const actions = useDockActions();
  const [snap, setSnap] = useState<GroupSnapshot>(() => readSnapshot(group, api));

  useEffect(() => {
    const update = () => setSnap(readSnapshot(group, api));
    update();
    const subs = [
      group.api.onDidActivePanelChange(update),
      group.api.onDidLocationChange(update),
      api.onDidMaximizedGroupChange(update),
      api.onDidAddPanel(update),
      api.onDidRemovePanel(update),
    ];
    return () => {
      for (const s of subs) s.dispose();
    };
  }, [group, api]);

  const activeId = snap.activeId;
  const win = useWindowsStore((s) => (activeId ? s.windows.find((w) => w.id === activeId) : undefined));
  const updated = useUpdatedStore((s) => (activeId ? s.at[activeId] : undefined));

  const stopPointer = (e: React.PointerEvent) => e.stopPropagation();

  const link = win?.linkGroup ?? 0;

  return (
    <div className="dock__actions" onPointerDown={stopPointer}>
      {win && (
        <button
          type="button"
          className="dock__action dock__action--link"
          aria-label={link === 0 ? "No link group. Click to link." : `Link group ${link}. Click to change.`}
          title="Cycle link group"
          onPointerDown={stopPointer}
          onClick={() => useWindowsStore.getState().cycleLinkGroup(win.id)}
        >
          <span
            className={link === 0 ? "win__dot win__dot--none" : "win__dot"}
            style={link === 0 ? undefined : { background: `var(--color-link${link})` }}
          />
          <span className="muted">{link === 0 ? "no link" : `link ${link}`}</span>
        </button>
      )}
      {win?.content.kind === "open" && (
        <span className="dock__updated muted" title="Last updated">
          {updated ? formatClock(updated) : "-"}
        </span>
      )}
      {win && (
        <button
          type="button"
          className="dock__action"
          aria-label="Pop out to OS window"
          title="Pop out to OS window"
          onPointerDown={stopPointer}
          onClick={() => actions?.popOut(win.id)}
        >
          ↗
        </button>
      )}
      {win && (
        <button
          type="button"
          className={snap.isFloating ? "dock__action dock__action--active" : "dock__action"}
          aria-label={snap.isFloating ? "Dock group" : "Float group"}
          title={snap.isFloating ? "Dock group back into grid" : "Float group"}
          disabled={!snap.canFloat}
          onPointerDown={stopPointer}
          onClick={() => actions?.toggleFloatWindow(win.id)}
        >
          {snap.isFloating ? "↙" : "⧉"}
        </button>
      )}
      {!snap.isFloating && win && (
        <button
          type="button"
          className={snap.isMaximized ? "dock__action dock__action--active" : "dock__action"}
          aria-label={snap.isMaximized ? "Restore group" : "Maximise group"}
          aria-pressed={snap.isMaximized}
          title={snap.isMaximized ? "Restore group" : "Maximise group"}
          onPointerDown={stopPointer}
          onClick={() => actions?.toggleMaximiseGroup(win.id)}
        >
          {snap.isMaximized ? "▣" : "□"}
        </button>
      )}
      <button
        type="button"
        className="dock__action dock__action--close"
        aria-label="Close group"
        title="Close group"
        onPointerDown={stopPointer}
        onClick={() => actions?.closeGroup(group.id)}
      >
        ×
      </button>
    </div>
  );
}
