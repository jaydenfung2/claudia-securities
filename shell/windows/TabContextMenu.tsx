import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LinkGroup } from "./windowTypes";
import { useDockActions, type TabMenuState } from "./dockActions";
import { useWindowsStore } from "./windowsStore";

const LINK_OPTIONS: readonly { group: LinkGroup; label: string }[] = [
  { group: 0, label: "None" },
  { group: 1, label: "Group 1" },
  { group: 2, label: "Group 2" },
  { group: 3, label: "Group 3" },
  { group: 4, label: "Group 4" },
];

export function TabContextMenu({ menu, onClose }: { menu: TabMenuState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const actions = useDockActions();
  const win = useWindowsStore((s) => s.windows.find((w) => w.id === menu.windowId));
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxX = Math.max(4, window.innerWidth - rect.width - 4);
    const maxY = Math.max(4, window.innerHeight - rect.height - 4);
    setPos({
      left: Math.min(Math.max(4, menu.x), maxX),
      top: Math.min(Math.max(4, menu.y), maxY),
    });
  }, [menu.x, menu.y]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onDismiss = () => onClose();
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onDismiss);
    window.addEventListener("blur", onDismiss);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("blur", onDismiss);
    };
  }, [onClose]);

  if (!win || !actions) return null;
  const info = actions.getPanelInfo(win.id);
  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  return createPortal(
    <div
      ref={ref}
      className="tab-menu"
      role="menu"
      aria-label="Tab actions"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button type="button" role="menuitem" className="tab-menu__item" onClick={() => run(() => useWindowsStore.getState().closeWindow(win.id))}>
        Close
      </button>
      <button
        type="button"
        role="menuitem"
        className="tab-menu__item"
        disabled={!info.hasOthers}
        onClick={() => run(() => actions.closeOthers(win.id))}
      >
        Close Others
      </button>
      <button
        type="button"
        role="menuitem"
        className="tab-menu__item"
        disabled={!info.hasRight}
        onClick={() => run(() => actions.closeRight(win.id))}
      >
        Close Right
      </button>
      <div className="tab-menu__sep" role="separator" />
      <button type="button" role="menuitem" className="tab-menu__item" onClick={() => run(() => useWindowsStore.getState().duplicateWindow(win.id))}>
        Duplicate Split
      </button>
      <button
        type="button"
        role="menuitem"
        className="tab-menu__item"
        disabled={!info.canFloat}
        onClick={() => run(() => actions.toggleFloatWindow(win.id))}
      >
        {info.isFloating ? "Dock" : "Float"}
      </button>
      <button type="button" role="menuitem" className="tab-menu__item" onClick={() => run(() => actions.popOut(win.id))}>
        Pop Out to OS Window
      </button>
      <div className="tab-menu__sep" role="separator" />
      <div className="tab-menu__heading muted">Link Group</div>
      {LINK_OPTIONS.map((opt) => (
        <button
          key={opt.group}
          type="button"
          role="menuitemradio"
          aria-checked={win.linkGroup === opt.group}
          className={win.linkGroup === opt.group ? "tab-menu__item tab-menu__item--active" : "tab-menu__item"}
          onClick={() => run(() => useWindowsStore.getState().setLinkGroup(win.id, opt.group))}
        >
          <span className="tab-menu__link-label">
            <span
              className={opt.group === 0 ? "win__dot win__dot--none" : "win__dot"}
              style={opt.group === 0 ? undefined : { background: `var(--color-link${opt.group})` }}
            />
            {opt.label}
          </span>
          {win.linkGroup === opt.group && <span aria-hidden="true">✓</span>}
        </button>
      ))}
    </div>,
    document.body,
  );
}
