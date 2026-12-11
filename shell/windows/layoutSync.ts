import { useAuthStore } from "@shell/auth/authStore";
import { isLayoutRecord, LAYOUT_VERSION, onLayoutChange, type DockController, type LayoutRecord } from "./layout";
import { CURRENT_LAYOUT, layoutApi, type LayoutApi } from "./layoutApi";

/** localStorage key of the autosaved current layout, without the user. */
export const LAYOUT_STORAGE_KEY = "pm.layout.current";
/** The copy in the browser follows a change after this long. */
export const LOCAL_SAVE_MS = 1000;
/** The copy on the server follows a change after this long. */
export const SERVER_SAVE_MS = 5000;

/** `pm.layout.current:<userId>` when the user is known, else `pm.layout.current`. */
export function layoutStorageKey(userId: string | null | undefined): string {
  return userId ? `${LAYOUT_STORAGE_KEY}:${userId}` : LAYOUT_STORAGE_KEY;
}

export interface SavedLayout {
  /** Milliseconds since 1970 when the browser copy was written. */
  savedAt: number;
  record: LayoutRecord;
}

export interface LayoutSyncDeps {
  api?: LayoutApi;
  /** null when storage is unavailable. */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  getUserId?: () => string | null;
  /** Called when the user becomes known after start. Returns unsubscribe. */
  subscribeUser?: (cb: (userId: string | null) => void) => () => void;
  subscribeChange?: (cb: () => void) => () => void;
  now?: () => number;
  /** Receives "pagehide". Defaults to window. */
  pageEvents?: Pick<Window, "addEventListener" | "removeEventListener"> | null;
}

function defaultStorage(): LayoutSyncDeps["storage"] {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const defaultUserId = () => useAuthStore.getState().user?.userId ?? null;

function defaultSubscribeUser(cb: (userId: string | null) => void): () => void {
  return useAuthStore.subscribe((s) => cb(s.user?.userId ?? null));
}

export function readLocal(deps: LayoutSyncDeps = {}): SavedLayout | null {
  const storage = deps.storage === undefined ? defaultStorage() : deps.storage;
  if (!storage) return null;
  const key = layoutStorageKey((deps.getUserId ?? defaultUserId)());
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) {
      const p = parsed as { savedAt?: unknown; record?: unknown };
      if (typeof p.savedAt === "number" && isLayoutRecord(p.record)) return { savedAt: p.savedAt, record: p.record };
      // A bare record, as written before the server copy existed.
      if (isLayoutRecord(parsed)) return { savedAt: 0, record: parsed };
    }
  } catch {
    // fall through to removal
  }
  try {
    storage.removeItem(key);
  } catch {
    // nothing to remove
  }
  return null;
}

function writeLocal(record: LayoutRecord, savedAt: number, deps: LayoutSyncDeps): void {
  const storage = deps.storage === undefined ? defaultStorage() : deps.storage;
  if (!storage) return;
  try {
    const saved: SavedLayout = { savedAt, record };
    storage.setItem(layoutStorageKey((deps.getUserId ?? defaultUserId)()), JSON.stringify(saved));
  } catch {
    // storage full or blocked: autosave is best effort
  }
}

/** Opens the browser's copy of the current layout, if any. Call before the deep link opens. */
export function restoreLocal(controller: DockController, deps: LayoutSyncDeps = {}): boolean {
  const saved = readLocal(deps);
  if (!saved) return false;
  try {
    controller.apply(saved.record);
    return true;
  } catch {
    const storage = deps.storage === undefined ? defaultStorage() : deps.storage;
    try {
      storage?.removeItem(layoutStorageKey((deps.getUserId ?? defaultUserId)()));
    } catch {
      // nothing to remove
    }
    return false;
  }
}

/** What counts as the person changing the layout: everything except pane sizes. */
function shapeOf(record: LayoutRecord): string {
  return JSON.stringify(record, (k, v: unknown) => (k === "size" || k === "width" || k === "height" ? undefined : v));
}

/**
 * Keeps the current layout saved: the browser copy after 1 s, the server copy
 * after 5 s (last write wins), both flushed when the page hides. Once the user
 * is known it also fetches the server copy and applies it when it is newer than
 * the browser copy and the person has not changed the layout since the page
 * loaded. Network failures are silent. Returns a stop function.
 */
export function startLayoutSync(controller: DockController, deps: LayoutSyncDeps = {}): () => void {
  const api = deps.api ?? layoutApi;
  const getUserId = deps.getUserId ?? defaultUserId;
  const now = deps.now ?? Date.now;
  const subscribeChange = deps.subscribeChange ?? onLayoutChange;
  const pageEvents = deps.pageEvents === undefined ? (typeof window === "undefined" ? null : window) : deps.pageEvents;

  let stopped = false;
  let localTimer: ReturnType<typeof setTimeout> | undefined;
  let serverTimer: ReturnType<typeof setTimeout> | undefined;
  let localDirty = false;
  let serverDirty = false;
  let applyingRemote = false;
  let touched = false;
  let fetched = false;

  const capture = (): LayoutRecord | null => {
    try {
      return controller.capture();
    } catch {
      return null;
    }
  };

  let baseline = capture();
  let baselineShape = baseline ? shapeOf(baseline) : null;

  const saveLocal = () => {
    clearTimeout(localTimer);
    localTimer = undefined;
    localDirty = false;
    const record = capture();
    if (record) writeLocal(record, now(), deps);
  };

  const saveServer = () => {
    clearTimeout(serverTimer);
    serverTimer = undefined;
    serverDirty = false;
    const record = capture();
    if (!record || !getUserId()) return;
    try {
      api.put(CURRENT_LAYOUT, record).catch(() => undefined);
    } catch {
      // never throws into the UI
    }
  };

  const off = subscribeChange(() => {
    if (stopped || applyingRemote) return;
    if (!touched && baselineShape !== null) {
      const record = capture();
      if (record && shapeOf(record) !== baselineShape) touched = true;
    }
    localDirty = true;
    serverDirty = true;
    clearTimeout(localTimer);
    clearTimeout(serverTimer);
    localTimer = setTimeout(saveLocal, LOCAL_SAVE_MS);
    serverTimer = setTimeout(saveServer, SERVER_SAVE_MS);
  });

  const flush = () => {
    if (localDirty) saveLocal();
    if (serverDirty) {
      clearTimeout(serverTimer);
      serverTimer = undefined;
      serverDirty = false;
      const record = capture();
      if (record && getUserId()) api.putOnExit(CURRENT_LAYOUT, record);
    }
  };
  pageEvents?.addEventListener("pagehide", flush);

  const fetchServer = async () => {
    if (fetched || stopped || !getUserId()) return;
    fetched = true;
    try {
      const stored = await api.get(CURRENT_LAYOUT);
      if (stopped || touched || !stored) return;
      if (stored.version !== LAYOUT_VERSION || !isLayoutRecord(stored.body)) return;
      const serverAt = Date.parse(stored.updatedAt);
      const localAt = readLocal(deps)?.savedAt ?? 0;
      if (Number.isNaN(serverAt) || serverAt <= localAt) return;
      const current = capture();
      if (current && shapeOf(current) === shapeOf(stored.body)) return;
      applyingRemote = true;
      try {
        controller.apply(stored.body);
      } finally {
        applyingRemote = false;
      }
      writeLocal(stored.body, serverAt, deps);
      baseline = capture();
      baselineShape = baseline ? shapeOf(baseline) : null;
    } catch {
      // offline, 401, no API in dev, or a record that would not apply: stay as we are
    }
  };

  let offUser: (() => void) | undefined;
  if (getUserId()) void fetchServer();
  else offUser = (deps.subscribeUser ?? defaultSubscribeUser)((id) => id && void fetchServer());

  return () => {
    stopped = true;
    clearTimeout(localTimer);
    clearTimeout(serverTimer);
    off();
    offUser?.();
    pageEvents?.removeEventListener("pagehide", flush);
  };
}
