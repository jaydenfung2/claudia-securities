import { PlatformNetworkError, setPlatformForTests, type ExternalSource, type Platform, type RawResponse } from "../platform";
import { setLocalData } from "../local/registry";
import type { LocalData, LocalListing } from "../local/types";
import { resetDeviceData, setDeviceDataForTests } from "./deps";

/** Test helpers: a fake Platform that records outside calls, and an in-memory LocalData. */
export interface ExternalCall {
  source: ExternalSource;
  pathAndQuery: string;
  url: URL;
}

export interface Harness {
  calls: ExternalCall[];
  blobs: Map<string, string>;
  clock: { now: Date };
  /** Return a body (object = 200 JSON), a RawResponse, or throw PlatformNetworkError. */
  respond: (fn: (call: ExternalCall) => unknown) => void;
  setKey: (has: boolean) => void;
  listings: Map<string, LocalListing>;
  closes: Map<string, { date: string; close: string }[]>;
}

export function listing(p: Partial<LocalListing> & { listingId: string }): LocalListing {
  const [exchange = "", symbol = ""] = p.listingId.split(":");
  return { symbol, exchange, name: symbol, assetClass: "equity", currency: "USD", securityId: null, active: true, cik: null, ...p };
}

export function installHarness(start = "2026-12-10T10:00:00Z"): Harness {
  const h: Harness = {
    calls: [],
    blobs: new Map(),
    clock: { now: new Date(start) },
    respond: () => undefined,
    setKey: () => undefined,
    listings: new Map(),
    closes: new Map(),
  };
  let handler: (call: ExternalCall) => unknown = () => ({ code: 404, status: "error", message: "?" });
  let key = true;
  h.respond = (fn) => {
    handler = fn;
  };
  h.setKey = (v) => {
    key = v;
  };
  const platform: Platform = {
    kind: "app",
    async server() {
      throw new Error("server not expected");
    },
    async external(source, pathAndQuery) {
      const call: ExternalCall = { source, pathAndQuery, url: new URL(pathAndQuery, "https://x.invalid") };
      h.calls.push(call);
      const out = handler(call);
      if (out instanceof PlatformNetworkError) throw out;
      if (typeof out === "object" && out !== null && "status" in out && "body" in out && "contentType" in out) return out as RawResponse;
      return { status: 200, body: JSON.stringify(out), contentType: "application/json" };
    },
    async externalStatus() {
      return { twelvedata: key };
    },
    async setContactEmail() {},
  };
  const data: LocalData = {
    async resolveListing(id) {
      const direct = h.listings.get(id);
      if (direct) return direct;
      return [...h.listings.values()].find((l) => l.securityId === id) ?? null;
    },
    async manualCloses(securityId) {
      return h.closes.get(securityId) ?? [];
    },
    blobs: {
      async get(k) {
        return h.blobs.get(k) ?? null;
      },
      async put(k, t) {
        h.blobs.set(k, t);
      },
      async delete(k) {
        h.blobs.delete(k);
      },
    },
  };
  resetDeviceData();
  setDeviceDataForTests({ now: () => h.clock.now });
  setPlatformForTests(platform);
  setLocalData(data);
  return h;
}

export function uninstallHarness(): void {
  setPlatformForTests(null);
  setLocalData(null);
  resetDeviceData();
}
