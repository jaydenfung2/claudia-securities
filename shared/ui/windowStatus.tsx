import { createContext, useContext, useEffect } from "react";

/** What a page tells its window's status bar and title bar. */
export interface WindowStatus {
  /** Data source, e.g. "provider". */
  source?: string | null;
  /** Age of the data in seconds. */
  dataAgeSeconds?: number | null;
  rows?: number | null;
  /** ISO UTC time of the last update, shown in the title bar as UK time. */
  updatedAt?: string | null;
  /** Show the data age in the stale colour. */
  stale?: boolean;
}

export type SetWindowStatus = (patch: WindowStatus) => void;

/** Provided by the shell's window frame. Outside a window it does nothing. */
export const WindowStatusContext = createContext<SetWindowStatus>(() => undefined);

/** Pages call this with their current status. The window frame shows it. */
export function useWindowStatus(status: WindowStatus): void {
  const set = useContext(WindowStatusContext);
  const { source, dataAgeSeconds, rows, updatedAt, stale } = status;
  useEffect(() => {
    set({ source, dataAgeSeconds, rows, updatedAt, stale });
  }, [set, source, dataAgeSeconds, rows, updatedAt, stale]);
}
