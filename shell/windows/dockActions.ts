import { createContext, useContext } from "react";

export interface TabMenuState {
  windowId: string;
  x: number;
  y: number;
}

export interface DockActions {
  /** Open the right-click context menu for a tab. */
  openTabMenu: (windowId: string, x: number, y: number) => void;
  /** Toggle maximise/restore for the given window's group (or focused window if omitted). */
  toggleMaximiseGroup: (windowId?: string) => void;
  /** Float or dock back the given window. */
  toggleFloatWindow: (windowId: string) => void;
  /** Close all other tabs in the given window's group. */
  closeOthers: (windowId: string) => void;
  /** Close all tabs to the right of the given window in its group. */
  closeRight: (windowId: string) => void;
  /** Close every tab in the given group. */
  closeGroup: (groupId: string) => void;
  /** Pop the given window out into a native Tauri OS window (or browser popup). */
  popOut: (windowId: string) => void;
  /** Query helpers for context menu / header controls. */
  getPanelInfo: (windowId: string) => {
    isFloating: boolean;
    canFloat: boolean;
    isMaximized: boolean;
    hasOthers: boolean;
    hasRight: boolean;
  };
}

export const DockActionsContext = createContext<DockActions | null>(null);

export function useDockActions(): DockActions | null {
  return useContext(DockActionsContext);
}
