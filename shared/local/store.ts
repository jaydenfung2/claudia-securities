import { create } from "zustand";

interface LocalDataState {
  /** Goes up whenever the local copy changes, so data hooks re-read from it. */
  version: number;
  /** ISO UTC time of the last successful sync, or null when the device has never synced. */
  lastSyncAt: string | null;
  syncing: boolean;
  /** Message of the last failed sync, or null. */
  error: string | null;
}

export const useLocalDataStore = create<LocalDataState>(() => ({
  version: 0,
  lastSyncAt: null,
  syncing: false,
  error: null,
}));

/** Tell hooks the local data changed. */
export function bumpLocalVersion(): void {
  useLocalDataStore.setState((s) => ({ version: s.version + 1 }));
}
