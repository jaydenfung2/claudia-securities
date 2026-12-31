/**
 * The local data layer (doc 12). startLocalData(me) opens the device database, keeps a synced copy of
 * the fund's shared data, builds the ticker directory, and answers most GET /api/... calls locally.
 */
import { useConnectivityStore } from "../api/connectivity";
import { getPlatform } from "../platform";
import { closeDb, dbBatch, dbCount, dbGet, dbGetAll, dbGetAllByIndex, getStoreVersion, hasIndexedDb, kvGet, kvSet, openDb } from "./db";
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

let securitiesByPairCache: { version: number; map: Promise<Map<string, SyncSecurity>> } | null = null;

function getSecuritiesByPair(): Promise<Map<string, SyncSecurity>> {
  const version = getStoreVersion("securities");
  if (!securitiesByPairCache || securitiesByPairCache.version !== version) {
    const map = dbGetAll<SyncSecurity>("securities").then(
      (all) => new Map(all.map((s) => [`${s.exchange}:${s.symbol}`, s])),
    );
    securitiesByPairCache = { version, map };
    map.catch(() => {
      if (securitiesByPairCache?.map === map) securitiesByPairCache = null;
    });
  }
  return securitiesByPairCache.map;
}

function resetSecuritiesCache(): void {
  securitiesByPairCache = null;
}

async function resolveListing(id: string): Promise<LocalListing | null> {
  const raw = id.trim();
  const colon = raw.indexOf(":");
  if (colon > 0) {
    const exchange = exchangeToMic(raw.slice(0, colon).trim());
    const symbol = raw.slice(colon + 1).trim().toUpperCase();
    if (symbol === "") return null;
    const key = `${exchange}:${symbol}`;
    const [dir, byPair] = await Promise.all([dbGet<DirectoryRow>("directory", key), getSecuritiesByPair()]);
    const sec = byPair.get(key);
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
  registerLocalRoutes(localRoutes);
  registerLocalRoutes(deviceDataRoutes);
  void getPlatform().setContactEmail(me.email).catch(() => undefined);

  void syncNow().catch(() => undefined);
  void refreshDirectoryIfStale();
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
  resetSecuritiesCache();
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
  resetSecuritiesCache();
  await closeDb();
}

export interface BlobCategoryStat {
  count: number;
  bytes: number;
}

export interface LocalStorageStats {
  available: boolean;
  cursor: number | null;
  lastSyncAt: string | null;
  counts: {
    portfolios: number;
    securities: number;
    trades: number;
    positions: number;
    pricesDaily: number;
    users: number;
    directory: number;
    blobs: number;
  };
  blobCategories: {
    quotes: BlobCategoryStat;
    history: BlobCategoryStat;
    fundamentals: BlobCategoryStat;
    logos: BlobCategoryStat;
    usage: BlobCategoryStat;
    other: BlobCategoryStat;
  };
  totalBlobBytes: number;
}

/** Summarises IndexedDB row counts, sync cursor, and cached blob sizes by category. */
export async function getLocalStorageStats(): Promise<LocalStorageStats> {
  const emptyCat = (): BlobCategoryStat => ({ count: 0, bytes: 0 });
  const blobCategories = {
    quotes: emptyCat(),
    history: emptyCat(),
    fundamentals: emptyCat(),
    logos: emptyCat(),
    usage: emptyCat(),
    other: emptyCat(),
  };
  if (!hasIndexedDb()) {
    return {
      available: false,
      cursor: null,
      lastSyncAt: null,
      counts: {
        portfolios: 0,
        securities: 0,
        trades: 0,
        positions: 0,
        pricesDaily: 0,
        users: 0,
        directory: 0,
        blobs: 0,
      },
      blobCategories,
      totalBlobBytes: 0,
    };
  }
  await openDb();
  const [
    cursor,
    lastSyncAt,
    portfolios,
    securities,
    trades,
    positions,
    pricesDaily,
    users,
    directory,
    allBlobs,
  ] = await Promise.all([
    kvGet<number>("cursor"),
    kvGet<string>("lastSyncAt"),
    dbCount("portfolios"),
    dbCount("securities"),
    dbCount("trades"),
    dbCount("positions"),
    dbCount("pricesDaily"),
    dbCount("users"),
    dbCount("directory"),
    dbGetAll<{ key: string; text: string }>("blobs"),
  ]);
  let totalBlobBytes = 0;
  for (const b of allBlobs) {
    const bytes = typeof b.text === "string" ? b.text.length : 0;
    totalBlobBytes += bytes;
    const k = b.key;
    let bucket: BlobCategoryStat;
    if (k.startsWith("quote:") || k.startsWith("yahoo:quote:") || k.startsWith("fx:") || k.startsWith("yahoo:fx:")) {
      bucket = blobCategories.quotes;
    } else if (k.startsWith("history/")) {
      bucket = blobCategories.history;
    } else if (k.startsWith("fundamentals/") || k.startsWith("filings/") || k.startsWith("sec/")) {
      bucket = blobCategories.fundamentals;
    } else if (k.startsWith("logo/")) {
      bucket = blobCategories.logos;
    } else if (k.startsWith("usage/")) {
      bucket = blobCategories.usage;
    } else {
      bucket = blobCategories.other;
    }
    bucket.count += 1;
    bucket.bytes += bytes;
  }
  return {
    available: true,
    cursor: typeof cursor === "number" ? cursor : null,
    lastSyncAt: lastSyncAt ?? null,
    counts: {
      portfolios,
      securities,
      trades,
      positions,
      pricesDaily,
      users,
      directory,
      blobs: allBlobs.length,
    },
    blobCategories,
    totalBlobBytes,
  };
}

/**
 * Deletes cached market quote, FX, and price-history blobs from IndexedDB so fresh data is pulled.
 * Keeps daily Twelve Data credit counters (`usage/*`), ticker directory, and synced fund tables intact.
 */
export async function clearMarketBlobCache(): Promise<number> {
  if (!hasIndexedDb()) return 0;
  await openDb();
  const allBlobs = await dbGetAll<{ key: string; text: string }>("blobs");
  const toDelete = allBlobs
    .map((b) => b.key)
    .filter(
      (k) =>
        k.startsWith("quote:") ||
        k.startsWith("yahoo:") ||
        k.startsWith("fx:") ||
        k.startsWith("history/"),
    );
  if (toDelete.length > 0) {
    await dbBatch([{ store: "blobs", delete: toDelete }]);
    bumpLocalVersion();
  }
  return toDelete.length;
}


