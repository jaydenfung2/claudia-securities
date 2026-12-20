/**
 * Tiny promise wrapper over IndexedDB for the device's local copy of the fund's data (doc 12).
 * One database, a handful of object stores, no schema tricks.
 */

export const DB_NAME = "claudia-local";
export const DB_VERSION = 1;

/** Store name -> key path. kv rows are { key, value }; blobs rows are { key, text }. */
export const STORE_KEYS = {
  kv: "key",
  portfolios: "portfolioId",
  securities: "securityId",
  trades: "tradeId",
  positions: ["portfolioId", "securityId"],
  users: "userId",
  pricesDaily: ["securityId", "date"],
  directory: "directoryId",
  blobs: "key",
} as const satisfies Record<string, string | string[]>;

export type StoreName = keyof typeof STORE_KEYS;

/** Indexes: store -> [index name, key path]. */
const INDEXES: Partial<Record<StoreName, [string, string][]>> = {
  trades: [["byPortfolio", "portfolioId"]],
  positions: [["byPortfolio", "portfolioId"]],
  pricesDaily: [["bySecurity", "securityId"]],
};

export type DbOp =
  | { store: StoreName; clear: true }
  | { store: StoreName; put: readonly unknown[] }
  | { store: StoreName; delete: readonly IDBValidKey[] };

let opening: Promise<IDBDatabase> | null = null;

function promisify<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed."));
  });
}

/** True when this environment has IndexedDB (jsdom does not, unless a test installs a fake). */
export function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined";
}

/** Opens (and creates) the database. The handle is cached. */
export function openDb(): Promise<IDBDatabase> {
  if (opening) return opening;
  const p = new Promise<IDBDatabase>((resolve, reject) => {
    if (!hasIndexedDb()) {
      reject(new Error("IndexedDB is not available."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of Object.keys(STORE_KEYS) as StoreName[]) {
        if (db.objectStoreNames.contains(name)) continue;
        const keyPath = STORE_KEYS[name];
        const store = db.createObjectStore(name, { keyPath: keyPath as string | string[] });
        for (const [idx, path] of INDEXES[name] ?? []) store.createIndex(idx, path);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // Another tab upgrading or deleting the database: let go so it can proceed.
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error("Could not open the local database."));
    req.onblocked = () => reject(new Error("The local database is blocked by another window."));
  });
  opening = p;
  p.catch(() => {
    if (opening === p) opening = null;
  });
  return p;
}

/** Closes the cached handle (tests, and before deleting the database). */
export async function closeDb(): Promise<void> {
  const p = opening;
  opening = null;
  if (p) (await p.catch(() => null))?.close();
}

export async function dbGet<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
  const db = await openDb();
  return promisify(db.transaction(store, "readonly").objectStore(store).get(key)) as Promise<T | undefined>;
}

export async function dbGetAll<T>(store: StoreName): Promise<T[]> {
  const db = await openDb();
  return promisify(db.transaction(store, "readonly").objectStore(store).getAll()) as Promise<T[]>;
}

export async function dbGetAllByIndex<T>(store: StoreName, index: string, value: IDBValidKey): Promise<T[]> {
  const db = await openDb();
  return promisify(db.transaction(store, "readonly").objectStore(store).index(index).getAll(value)) as Promise<T[]>;
}

export async function dbCount(store: StoreName): Promise<number> {
  const db = await openDb();
  return promisify(db.transaction(store, "readonly").objectStore(store).count());
}

const storeVersions = new Map<StoreName, number>();

/** Monotonic write counter for a store, bumped on every committed dbBatch touching that store. */
export const getStoreVersion = (store: StoreName): number => storeVersions.get(store) ?? 0;

/** Runs every operation in one transaction: all of them happen or none do. */
export async function dbBatch(ops: readonly DbOp[]): Promise<void> {
  if (ops.length === 0) return;
  const db = await openDb();
  const names = [...new Set(ops.map((o) => o.store))];
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(names, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB write failed."));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB write aborted."));
    for (const op of ops) {
      const s = tx.objectStore(op.store);
      if ("clear" in op) s.clear();
      else if ("put" in op) for (const row of op.put) s.put(row);
      else for (const key of op.delete) s.delete(key);
    }
  });
  for (const name of names) storeVersions.set(name, (storeVersions.get(name) ?? 0) + 1);
}

export const dbPutMany = (store: StoreName, rows: readonly unknown[]): Promise<void> => dbBatch([{ store, put: rows }]);
export const dbClear = (store: StoreName): Promise<void> => dbBatch([{ store, clear: true }]);

// ---- kv helpers ----

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const row = await dbGet<{ key: string; value: T }>("kv", key);
  return row?.value;
}

export const kvSet = (key: string, value: unknown): Promise<void> => dbPutMany("kv", [{ key, value }]);
export const kvDelete = (key: string): Promise<void> => dbBatch([{ store: "kv", delete: [key] }]);
