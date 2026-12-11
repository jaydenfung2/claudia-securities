import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DockController, LayoutRecord } from "./layout";
import type { LayoutApi } from "./layoutApi";
import { layoutStorageKey, LAYOUT_STORAGE_KEY, readLocal, restoreLocal, startLayoutSync } from "./layoutSync";

const TICKERS = { 0: null, 1: null, 2: null, 3: null, 4: null } as const;
const rec = (id: string): LayoutRecord => ({
  version: 1,
  dock: { grid: { id } },
  windows: [{ id, content: { kind: "help", command: null }, ticker: null, takesTicker: false, linkGroup: 0 }],
  tickers: { ...TICKERS },
  focusedId: id,
});

function setup(opts: { user?: string | null; current?: LayoutRecord } = {}) {
  let current = opts.current ?? rec("w1");
  const listeners = new Set<() => void>();
  const controller = {
    capture: vi.fn(() => current),
    apply: vi.fn((r: LayoutRecord) => {
      current = r;
    }),
  } as unknown as DockController & { apply: ReturnType<typeof vi.fn> };
  const api = {
    list: vi.fn(),
    get: vi.fn(),
    put: vi.fn(() => Promise.resolve({ name: "_current", version: 1, updatedAt: "" })),
    remove: vi.fn(),
    putOnExit: vi.fn(),
  };
  const pageEvents = new EventTarget();
  const user = { id: opts.user === undefined ? "u1" : opts.user };
  const start = (extra: Parameters<typeof startLayoutSync>[1] = {}) =>
    startLayoutSync(controller, {
      api: api as unknown as LayoutApi,
      getUserId: () => user.id,
      subscribeChange: (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      subscribeUser: () => () => undefined,
      pageEvents: pageEvents as unknown as Window,
      ...extra,
    });
  const change = (r: LayoutRecord) => {
    current = r;
    for (const cb of [...listeners]) cb();
  };
  return { controller, api, start, change, pageEvents, listeners, user };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-11T10:00:00.000Z"));
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("storage key", () => {
  it("is per user, falling back to the plain key", () => {
    expect(layoutStorageKey("u1")).toBe("pm.layout.current:u1");
    expect(layoutStorageKey(null)).toBe("pm.layout.current");
    expect(layoutStorageKey(undefined)).toBe(LAYOUT_STORAGE_KEY);
  });
});

describe("local copy", () => {
  it("writes { savedAt, record } to the user's key one second after a change", async () => {
    const s = setup();
    s.api.get.mockResolvedValue(null);
    const stop = s.start();
    s.change(rec("w2"));
    await vi.advanceTimersByTimeAsync(999);
    expect(window.localStorage.getItem("pm.layout.current:u1")).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    const saved = JSON.parse(window.localStorage.getItem("pm.layout.current:u1") ?? "null") as { savedAt: number; record: LayoutRecord };
    expect(saved.savedAt).toBe(Date.now());
    expect(saved.record).toEqual(rec("w2"));
    expect(window.localStorage.getItem(LAYOUT_STORAGE_KEY)).toBeNull();
    stop();
  });

  it("restoreLocal applies the saved record and drops a bad one", () => {
    const s = setup();
    window.localStorage.setItem("pm.layout.current:u1", JSON.stringify({ savedAt: 5, record: rec("w9") }));
    expect(restoreLocal(s.controller, { getUserId: () => "u1" })).toBe(true);
    expect(s.controller.apply).toHaveBeenCalledWith(rec("w9"));
    window.localStorage.setItem("pm.layout.current:u1", "{nope");
    expect(readLocal({ getUserId: () => "u1" })).toBeNull();
    expect(window.localStorage.getItem("pm.layout.current:u1")).toBeNull();
  });

  it("does not read another user's copy", () => {
    window.localStorage.setItem("pm.layout.current:u1", JSON.stringify({ savedAt: 5, record: rec("w9") }));
    expect(readLocal({ getUserId: () => "u2" })).toBeNull();
    expect(readLocal({ getUserId: () => null })).toBeNull();
  });
});

describe("server autosave", () => {
  it("puts _current five seconds after the last change (debounced)", async () => {
    const s = setup();
    s.api.get.mockResolvedValue(null);
    const stop = s.start();
    s.change(rec("w2"));
    await vi.advanceTimersByTimeAsync(3000);
    s.change(rec("w3"));
    await vi.advanceTimersByTimeAsync(4999);
    expect(s.api.put).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(s.api.put).toHaveBeenCalledTimes(1);
    expect(s.api.put).toHaveBeenCalledWith("_current", rec("w3"));
    stop();
  });

  it("flushes on pagehide with the exit request", async () => {
    const s = setup();
    s.api.get.mockResolvedValue(null);
    const stop = s.start();
    s.change(rec("w2"));
    s.pageEvents.dispatchEvent(new Event("pagehide"));
    expect(s.api.putOnExit).toHaveBeenCalledWith("_current", rec("w2"));
    expect(window.localStorage.getItem("pm.layout.current:u1")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(10000);
    expect(s.api.put).not.toHaveBeenCalled();
    stop();
  });

  it("does nothing on pagehide when nothing changed", async () => {
    const s = setup();
    s.api.get.mockResolvedValue(null);
    const stop = s.start();
    s.pageEvents.dispatchEvent(new Event("pagehide"));
    expect(s.api.putOnExit).not.toHaveBeenCalled();
    stop();
  });

  it("stays silent when the save fails", async () => {
    const s = setup();
    s.api.get.mockRejectedValue(new Error("offline"));
    s.api.put.mockRejectedValue(new Error("401"));
    const stop = s.start();
    s.change(rec("w2"));
    await vi.advanceTimersByTimeAsync(6000);
    expect(s.api.put).toHaveBeenCalled();
    stop();
  });

  it("does not call the server without a user", async () => {
    const s = setup({ user: null });
    const stop = s.start();
    s.change(rec("w2"));
    await vi.advanceTimersByTimeAsync(6000);
    expect(s.api.get).not.toHaveBeenCalled();
    expect(s.api.put).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(LAYOUT_STORAGE_KEY)).not.toBeNull();
    stop();
  });

  it("stop cancels pending saves", async () => {
    const s = setup();
    s.api.get.mockResolvedValue(null);
    const stop = s.start();
    s.change(rec("w2"));
    stop();
    await vi.advanceTimersByTimeAsync(10000);
    expect(s.api.put).not.toHaveBeenCalled();
    expect(s.listeners.size).toBe(0);
  });
});

describe("server copy on start", () => {
  const stored = (r: LayoutRecord, updatedAt: string) => ({ name: "_current", version: 1, body: r, updatedAt });

  it("applies a server copy newer than the local one", async () => {
    const s = setup();
    window.localStorage.setItem("pm.layout.current:u1", JSON.stringify({ savedAt: Date.parse("2026-12-11T09:00:00Z"), record: rec("w1") }));
    s.api.get.mockResolvedValue(stored(rec("w7"), "2026-12-11T09:30:00.000Z"));
    const stop = s.start();
    await flush();
    expect(s.api.get).toHaveBeenCalledWith("_current");
    expect(s.controller.apply).toHaveBeenCalledWith(rec("w7"));
    // the applied copy is kept locally with the server's time, and is not echoed back
    const saved = JSON.parse(window.localStorage.getItem("pm.layout.current:u1") ?? "null") as { savedAt: number };
    expect(saved.savedAt).toBe(Date.parse("2026-12-11T09:30:00.000Z"));
    await vi.advanceTimersByTimeAsync(10000);
    expect(s.api.put).not.toHaveBeenCalled();
    stop();
  });

  it("applies when there is no local copy", async () => {
    const s = setup();
    s.api.get.mockResolvedValue(stored(rec("w7"), "2026-12-11T09:30:00.000Z"));
    const stop = s.start();
    await flush();
    expect(s.controller.apply).toHaveBeenCalled();
    stop();
  });

  it("ignores a server copy that is older or equal", async () => {
    const s = setup();
    window.localStorage.setItem("pm.layout.current:u1", JSON.stringify({ savedAt: Date.parse("2026-12-11T09:30:00Z"), record: rec("w1") }));
    s.api.get.mockResolvedValue(stored(rec("w7"), "2026-12-11T09:30:00.000Z"));
    const stop = s.start();
    await flush();
    expect(s.controller.apply).not.toHaveBeenCalled();
    stop();
  });

  it("ignores it when the person changed the layout first", async () => {
    const s = setup();
    let resolve: (v: unknown) => void = () => undefined;
    s.api.get.mockReturnValue(new Promise((r) => (resolve = r)));
    const stop = s.start();
    s.change(rec("w2"));
    resolve(stored(rec("w7"), "2026-12-11T09:30:00.000Z"));
    await flush();
    expect(s.controller.apply).not.toHaveBeenCalled();
    stop();
  });

  it("a resize alone does not count as a change", async () => {
    const sized = (n: number): LayoutRecord => ({ ...rec("w1"), dock: { grid: { id: "w1", size: n, width: n } } });
    const s = setup({ current: sized(1) });
    let resolve: (v: unknown) => void = () => undefined;
    s.api.get.mockReturnValue(new Promise((r) => (resolve = r)));
    const stop = s.start();
    s.change(sized(2));
    resolve(stored(rec("w7"), "2026-12-11T09:30:00.000Z"));
    await flush();
    expect(s.controller.apply).toHaveBeenCalledWith(rec("w7"));
    stop();
  });

  it("ignores a server copy with the wrong version or shape", async () => {
    const s = setup();
    s.api.get.mockResolvedValue({ name: "_current", version: 2, body: rec("w7"), updatedAt: "2026-12-11T09:30:00.000Z" });
    let stop = s.start();
    await flush();
    stop();
    s.api.get.mockResolvedValue(stored({ nope: true } as unknown as LayoutRecord, "2026-12-11T09:30:00.000Z"));
    stop = s.start();
    await flush();
    expect(s.controller.apply).not.toHaveBeenCalled();
    stop();
  });

  it.each([
    ["offline", () => Promise.reject(new Error("network"))],
    ["a 401", () => Promise.reject(Object.assign(new Error("Unauthorised"), { status: 401 }))],
  ])("is silent on %s", async (_n, fail) => {
    const s = setup();
    s.api.get.mockImplementation(fail);
    const stop = s.start();
    await flush();
    expect(s.controller.apply).not.toHaveBeenCalled();
    stop();
  });

  it("is silent when the record will not apply", async () => {
    const s = setup();
    s.controller.apply.mockImplementation(() => {
      throw new Error("bad dock");
    });
    s.api.get.mockResolvedValue(stored(rec("w7"), "2026-12-11T09:30:00.000Z"));
    const stop = s.start();
    await flush();
    stop();
  });

  it("waits for the user to be known", async () => {
    const s = setup({ user: null });
    let known: (id: string | null) => void = () => undefined;
    s.api.get.mockResolvedValue(stored(rec("w7"), "2026-12-11T09:30:00.000Z"));
    const stop = s.start({
      subscribeUser: (cb) => {
        known = cb;
        return () => undefined;
      },
    });
    await flush();
    expect(s.api.get).not.toHaveBeenCalled();
    s.user.id = "u1";
    known("u1");
    await flush();
    expect(s.api.get).toHaveBeenCalledTimes(1);
    expect(s.controller.apply).toHaveBeenCalled();
    stop();
  });
});
