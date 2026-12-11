import type { JsonCache } from "../../core/market/cache";
import { getLocalData } from "../local/registry";
import { resetMinuteWindow } from "./budget";

/** Plan limits and covered markets. Twelve Data free plan defaults, as on the server. */
export interface DeviceMarketConfig {
  dailyLimit: number;
  minuteLimit: number;
  pricedMics: ReadonlySet<string>;
}

const DEFAULT_CONFIG: DeviceMarketConfig = {
  dailyLimit: 800,
  minuteLimit: 8,
  pricedMics: new Set(["XNAS", "XNYS", "ARCX", "XASE", "BATS"]),
};

let config: DeviceMarketConfig = DEFAULT_CONFIG;
let clock: () => Date = () => new Date();
let memory: Map<string, unknown> | null = null;

export const marketConfig = (): DeviceMarketConfig => config;
export const now = (): Date => clock();

/** Test hook: override the clock and limits. */
export function setDeviceDataForTests(opts: { now?: () => Date; config?: Partial<DeviceMarketConfig> }): void {
  if (opts.now) clock = opts.now;
  if (opts.config) config = { ...config, ...opts.config };
}

/** Test hook: forget in-memory caches, the minute window and overrides. */
export function resetDeviceData(): void {
  config = DEFAULT_CONFIG;
  clock = () => new Date();
  memory = null;
  resetMinuteWindow();
}

/**
 * Quote and FX cache: a short in-memory layer over the device blob cache, so repeated polls do
 * not touch IndexedDB. Values are Stamped (core/market/cache), freshness is decided by the caller.
 */
export function deviceCache(): JsonCache {
  memory ??= new Map();
  const mem = memory;
  const blobKey = (key: string) => `market/cache/${key}.json`;
  return {
    async get<T>(key: string): Promise<T | null> {
      if (mem.has(key)) return mem.get(key) as T;
      const text = await getLocalData().blobs.get(blobKey(key));
      if (text === null) return null;
      try {
        const v = JSON.parse(text) as T;
        mem.set(key, v);
        return v;
      } catch {
        return null;
      }
    },
    async put(key, value) {
      mem.set(key, value);
      await getLocalData().blobs.put(blobKey(key), JSON.stringify(value));
    },
  };
}

