import type { Env } from "../../worker/types";
import { createMemoryBlobStore, createR2BlobStore, type BlobStore } from "./blobs";
import { createDefaultCache, type JsonCache } from "./cache";

/** Injectable pieces for tests. Production uses the defaults. */
export interface MarketDeps {
  fetch: typeof fetch;
  now: () => Date;
  cache: JsonCache;
  /** Used by getBlobStore(env). */
  blobs?: BlobStore;
}

let overrides: Partial<MarketDeps> = {};
let defaultCache: JsonCache | null = null;
let memoryBlobs: BlobStore | null = null;

export function setMarketDeps(deps: Partial<MarketDeps>): void {
  overrides = { ...overrides, ...deps };
}

export function resetMarketDeps(): void {
  overrides = {};
  defaultCache = null;
  memoryBlobs = null;
}

/** Blob store for history and logos: the override, else R2 (MARKET_CACHE), else a module-level memory store. */
export function getBlobStore(env: Env): BlobStore {
  if (overrides.blobs) return overrides.blobs;
  if (env.MARKET_CACHE) return createR2BlobStore(env.MARKET_CACHE);
  memoryBlobs ??= createMemoryBlobStore();
  return memoryBlobs;
}

export function getMarketDeps(): MarketDeps {
  defaultCache ??= createDefaultCache();
  return {
    fetch: overrides.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    now: overrides.now ?? (() => new Date()),
    cache: overrides.cache ?? defaultCache,
  };
}

export interface MarketConfig {
  /** null when not set. */
  apiKey: string | null;
  dailyLimit: number;
  minuteLimit: number;
  pricedMics: ReadonlySet<string>;
}

const positiveInt = (raw: string | undefined, fallback: number): number => {
  const n = raw !== undefined && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  return n > 0 ? n : fallback;
};

export function marketConfig(env: Env): MarketConfig {
  const mics = (env.TWELVE_DATA_PRICED_MICS ?? "XNAS,XNYS,ARCX,XASE,BATS")
    .split(",")
    .map((m) => m.trim().toUpperCase())
    .filter((m) => m !== "");
  return {
    apiKey: env.TWELVE_DATA_API_KEY?.trim() ? env.TWELVE_DATA_API_KEY.trim() : null,
    dailyLimit: positiveInt(env.TWELVE_DATA_DAILY_CREDITS, 800),
    minuteLimit: positiveInt(env.TWELVE_DATA_MINUTE_CREDITS, 8),
    pricedMics: new Set(mics),
  };
}
