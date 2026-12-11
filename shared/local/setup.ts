/** Shared test setup: a fresh fake IndexedDB, fake platform and empty stores for every test. */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach } from "vitest";
import { useConnectivityStore } from "../api/connectivity";
import { useSessionStore } from "../api/session";
import { setPlatformForTests } from "../platform";
import { closeDb } from "./db";
import { stopLocalDataForTests } from "./index";
import { clearLocalRoutes } from "./router";
import { useLocalDataStore } from "./store";
import { makeFakePlatform, type FakePlatform } from "./testUtils";

export function useFreshLocalEnv(): { platform: () => FakePlatform } {
  let platform: FakePlatform;
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    platform = makeFakePlatform();
    setPlatformForTests(platform);
    clearLocalRoutes();
    useLocalDataStore.setState({ version: 0, lastSyncAt: null, syncing: false, error: null });
    useConnectivityStore.setState({ online: true, reconnects: 0 });
    useSessionStore.getState().reset();
    localStorage.clear();
  });
  afterEach(async () => {
    await stopLocalDataForTests();
    await closeDb();
    setPlatformForTests(null);
    clearLocalRoutes();
  });
  return { platform: () => platform };
}
