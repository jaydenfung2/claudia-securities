/**
 * The local data layer (doc 12). startLocalData(me) opens the device database, keeps a synced copy of
 * the fund's shared data, builds the ticker directory, and answers most GET /api/... calls locally.
 */
import { useConnectivityStore } from "../api/connectivity";
import { getPlatform } from "../platform";
import { closeDb, dbBatch, dbGet, dbGetAll, dbGetAllByIndex, hasIndexedDb, kvGet, kvSet, openDb } from "./db";
import { refreshDirectoryIfStale, type DirectoryRow } from "./directory";
import { exchangeToMic } from "./exchanges";
import { ME_CACHE_KEY, setLocalMe, type LocalMe } from "./me";
import { setLocalData } from "./registry";
import { localRoutes, resetDirectoryCache } from "./routes";
import { registerLocalRoutes } from "./router";
import { loadSyncState, resetSyncState, stopSync, syncNow, SYNC_INTERVAL_MS } from "./sync";
import { bumpLocalVersion } from "./store";
import type { BlobCache, LocalData, LocalListing } from "./types";
import type { SyncPrice, SyncSecurity } from "../api/sync";
import { deviceDataRoutes } from "../devicedata";

/**
 * Outside data (directory files, SEC, market data) can only be fetched by the desktop app's native
 * layer, or by the Vite dev proxy in local development. A deployed website in a browser keeps using
 * the server's routes for those, so it still works until the browser version is retired.
 */
function canFetchOutsideData(): boolean {
  return getPlatform().kind === "app" || import.meta.env.DEV;
}

const OUTSIDE_DATA_PREFIXES = ["/api/listings", "/api/directory"];

export { registerLocalRoutes, matchLocalRoute } from "./router";
export { useLocalDataStore } from "./store";
export { syncNow, syncIfStale } from "./sync";
export { buildDirectory } from "./directory";
export { ME_CACHE_KEY, type LocalMe } from "./me";

declare global {
  interface Window {
    /** Called by the sign-out code to clear the signed-in person's data from this device. */
    __CLAUDIA_SIGN_OUT__?: () => Promise<void>;
  }
}

const blobs: BlobCache = {
  async get(key) {
    const row = await dbGet<{ key: string; text: string }>("blobs", key);
    return row ? row.text : null;
  },
  async put(key, text) {
    await dbBatch([{ store: "blobs", put: [{ key, text }] }]);
  },
  async delete(key) {
    await dbBatch([{ store: "blobs", delete: [key] }]);
  },
};

function fromSecurity(s: SyncSecurity, cik: string | null): LocalListing {
  return {
    listingId: `${s.exchange}:${s.symbol}`,
    symbol: s.symbol,
    exchange: s.exchange,
    name: s.name,
    assetClass: s.assetClass,
    currency: s.currency,
    securityId: s.securityId,
    active: s.active,
    cik,
  };
}

async function resolveListing(id: string): Promise<LocalListing | null> {
  const raw = id.trim();
  const colon = raw.indexOf(":");
  if (colon > 0) {
    const exchange = exchangeToMic(raw.slice(0, colon).trim());
    const symbol = raw.slice(colon + 1).trim().toUpperCase();
    if (symbol === "") return null;
    const dir = await dbGet<DirectoryRow>("directory", `${exchange}:${symbol}`);
    const sec = (await dbGetAll<SyncSecurity>("securities")).find((s) => s.exchange === exchange && s.symbol === symbol);
    if (sec) return fromSecurity(sec, dir?.cik ?? null);
    if (!dir) return null;
    return { listingId: dir.directoryId, symbol: dir.symbol, exchange: dir.exchange, name: dir.name, assetClass: dir.assetClass, currency: dir.currency, securityId: null, active: dir.active, cik: dir.cik };
  }
  const sec = await dbGet<SyncSecurity>("securities", raw);
  if (!sec) return null;
  const dir = await dbGet<DirectoryRow>("directory", `${sec.exchange}:${sec.symbol}`);
  return fromSecurity(sec, dir?.cik ?? null);
}

const localData: LocalData = {
  resolveListing,
  async manualCloses(securityId) {
    const rows = await dbGetAllByIndex<SyncPrice>("pricesDaily", "bySecurity", securityId);
    return rows.map((r) => ({ date: r.date, close: r.close })).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  },
  blobs,
};

let timer: ReturnType<typeof setInterval> | null = null;
let unsubscribe: (() => void) | null = null;

function stopSchedule(): void {
  if (timer !== null) clearInterval(timer);
  timer = null;
  unsubscribe?.();
  unsubscribe = null;
}

/** Start the local layer for the signed-in person. Safe to call again. Never throws: without a database the screens use the server. */
export async function startLocalData(me: LocalMe): Promise<void> {
  if (!hasIndexedDb()) return;
  stopSchedule();
  try {
    await openDb();
    // A different person on this device: drop the previous person's copy first.
    const previous = await kvGet<LocalMe>("me");
    if (previous && previous.userId !== me.userId) {
      await clearFundTables();
      resetSyncState();
    }
    setLocalMe(me);
    await kvSet("me", me);
    await loadSyncState();
  } catch {
    return;
  }
  setLocalData(localData);
  if (canFetchOutsideData()) {
    registerLocalRoutes(localRoutes);
    registerLocalRoutes(deviceDataRoutes);
  } else {
    registerLocalRoutes(localRoutes.filter((r) => !OUTSIDE_DATA_PREFIXES.some((p) => r.pattern.startsWith(p))));
  }
  void getPlatform().setContactEmail(me.email).catch(() => undefined);

  void syncNow().catch(() => undefined);
  if (canFetchOutsideData()) void refreshDirectoryIfStale();
  timer = setInterval(() => void syncNow().catch(() => undefined), SYNC_INTERVAL_MS);
  unsubscribe = useConnectivityStore.subscribe((s, prev) => {
    if (s.reconnects !== prev.reconnects) void syncNow().catch(() => undefined);
  });
}

async function clearFundTables(): Promise<void> {
  await dbBatch([
    ...(["portfolios", "securities", "trades", "positions", "users", "pricesDaily"] as const).map((store) => ({ store, clear: true as const })),
    { store: "kv", delete: ["cursor", "lastSyncAt", "me"] },
  ]);
}

/**
 * Sign out: forget the fund's data on this device (cursor, sync time, who is signed in, portfolios,
 * securities, trades, positions, users, daily prices). The ticker directory and outside-data blobs stay.
 */
export async function wipeFundData(): Promise<void> {
  stopSchedule();
  stopSync();
  resetSyncState();
  setLocalMe(null);
  try {
    localStorage.removeItem(ME_CACHE_KEY);
  } catch {
    // no storage
  }
  if (hasIndexedDb()) {
    try {
      await openDb();
      await clearFundTables();
    } catch {
      // Nothing to wipe if the database cannot be opened.
    }
  }
  resetDirectoryCache();
  bumpLocalVersion();
}

if (typeof window !== "undefined") window.__CLAUDIA_SIGN_OUT__ = wipeFundData;

/** Test hook: close the database handle and forget in-memory state. */
export async function stopLocalDataForTests(): Promise<void> {
  stopSchedule();
  stopSync();
  resetSyncState();
  setLocalMe(null);
  setLocalData(null);
  resetDirectoryCache();
  await closeDb();
}


