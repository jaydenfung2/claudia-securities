/**
 * Keeps the device's copy of the fund's shared data in step with the server (GET /api/sync).
 * Schedule (set up in index.ts and the API client): at startup, every 24 h while open, when the
 * connection comes back, after every successful write, and when a screen reads shared data
 * (throttled to once per 15 s).
 */
import { getAppInfo } from "../desktop/appInfo";
import { useConnectivityStore } from "../api/connectivity";
import { useSessionStore } from "../api/session";
import type { SyncResponse } from "../api/sync";
import { getPlatform, PlatformNetworkError } from "../platform";
import { dbBatch, kvGet, type DbOp } from "./db";
import { bumpLocalVersion, useLocalDataStore } from "./store";

export const SYNC_THROTTLE_MS = 15_000;
export const SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** A sync could not finish. status 0 is "no answer", 401 is signed out. */
export class SyncError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "SyncError";
    this.status = status;
  }
}

const FUND_TABLES = ["portfolios", "securities", "trades", "positions", "users", "pricesDaily"] as const;

interface SyncState {
  /** True once startLocalData has opened the database. */
  active: boolean;
  /** True when the device holds a copy (a cursor is stored). */
  hasSynced: boolean;
  lastSyncMs: number;
  lastAttemptMs: number;
  inflight: Promise<void> | null;
  /** Bumped by wipes so a sync that was running discards its answer. */
  generation: number;
}

const state: SyncState = { active: false, hasSynced: false, lastSyncMs: 0, lastAttemptMs: 0, inflight: null, generation: 0 };

export const isSyncActive = (): boolean => state.active;
export const hasSyncedBefore = (): boolean => state.hasSynced;

/** Reads the stored cursor and time. Call after opening the database. */
export async function loadSyncState(): Promise<void> {
  const [cursor, at] = await Promise.all([kvGet<number>("cursor"), kvGet<string>("lastSyncAt")]);
  state.active = true;
  state.hasSynced = typeof cursor === "number";
  state.lastSyncMs = at ? Date.parse(at) || 0 : 0;
  useLocalDataStore.setState({ lastSyncAt: at ?? null });
}

/** Forget in-memory sync state (sign out). Running syncs discard their answer. */
export function resetSyncState(): void {
  state.generation += 1;
  state.hasSynced = false;
  state.lastSyncMs = 0;
  state.lastAttemptMs = 0;
  state.inflight = null;
  useLocalDataStore.setState({ lastSyncAt: null, syncing: false, error: null });
}

export function stopSync(): void {
  state.active = false;
}

function fail(status: number, message: string): never {
  throw new SyncError(status, message);
}

async function fetchSync(cursor: number): Promise<SyncResponse> {
  const app = getAppInfo();
  const headers: Record<string, string> = { Accept: "application/json", ...(app ? { "X-App-Version": app.version, "X-App-Platform": app.platform } : {}) };
  let res;
  try {
    res = await getPlatform().server("GET", `/api/sync?since=${cursor}`, undefined, headers);
  } catch (e) {
    if (e instanceof PlatformNetworkError) useConnectivityStore.getState().markOffline();
    return fail(0, "Could not reach the server.");
  }
  useConnectivityStore.getState().markOnline();
  if (res.status === 401) {
    useSessionStore.getState().markSignedOut();
    return fail(401, "Your session has ended. Sign in again.");
  }
  if (res.status < 200 || res.status >= 300) return fail(res.status, `Sync failed (${res.status}).`);
  try {
    const json = JSON.parse(res.body) as SyncResponse;
    if (typeof json.cursor !== "number") throw new Error("no cursor");
    return json;
  } catch {
    return fail(res.status, "The server sent a sync answer that could not be read.");
  }
}

async function runSync(): Promise<void> {
  const gen = state.generation;
  state.lastAttemptMs = Date.now();
  useLocalDataStore.setState({ syncing: true });
  try {
    const cursor = (await kvGet<number>("cursor")) ?? 0;
    const res = await fetchSync(cursor);
    if (gen !== state.generation) return;
    const full = res.full === true;
    const ops: DbOp[] = [];
    let changed = full;
    for (const table of FUND_TABLES) {
      const rows = res[table] ?? [];
      if (full) ops.push({ store: table, clear: true });
      if (rows.length > 0) {
        changed = true;
        ops.push({ store: table, put: rows });
      }
    }
    const at = new Date().toISOString();
    ops.push({
      store: "kv",
      put: [
        { key: "cursor", value: res.cursor },
        { key: "lastSyncAt", value: at },
      ],
    });
    await dbBatch(ops);
    if (gen !== state.generation) return;
    state.hasSynced = true;
    state.lastSyncMs = Date.parse(at);
    useLocalDataStore.setState({ lastSyncAt: at, error: null });
    if (changed) bumpLocalVersion();
  } catch (e) {
    if (gen === state.generation) useLocalDataStore.setState({ error: e instanceof Error ? e.message : "Sync failed." });
    throw e;
  } finally {
    if (gen === state.generation) useLocalDataStore.setState({ syncing: false });
  }
}

/**
 * Pull everything that changed since the stored cursor. Calls made while a sync is running share it,
 * unless `fresh` is set (after a write): then one more sync runs right after the current one, so the
 * write is certain to be included.
 */
export function syncNow(opts: { fresh?: boolean } = {}): Promise<void> {
  if (!state.active) return Promise.resolve();
  const running = state.inflight;
  if (running && !opts.fresh) return running;
  // With a sync already running, wait for it (its failure is not ours), then run a new one.
  const p: Promise<void> = (running ? running.catch(() => undefined).then(runSync) : runSync()).finally(() => {
    if (state.inflight === p) state.inflight = null;
  });
  state.inflight = p;
  return p;
}

/** Sync unless one finished or was tried within `maxAgeMs`. Never throws; failures are in the store. */
export async function syncIfStale(maxAgeMs: number): Promise<void> {
  if (!state.active) return;
  if (state.inflight) {
    await state.inflight.catch(() => undefined);
    return;
  }
  const last = Math.max(state.lastSyncMs, state.lastAttemptMs);
  if (Date.now() - last < maxAgeMs) return;
  await syncNow().catch(() => undefined);
}

/** Resolves once the device has a copy of the fund's data, syncing first if it never did. Rejects with SyncError. */
export async function ensureFirstSync(): Promise<void> {
  if (!state.active || state.hasSynced) return;
  await syncNow();
}
