import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { api, ApiError } from "./client";
import { RECONNECT_POLL_MS, useConnectivityStore } from "./connectivity";
import { useApi } from "./useApi";

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const OFFLINE = "You're offline. Changes are switched off until the connection is back.";

beforeEach(() => {
  useConnectivityStore.setState({ online: true, reconnects: 0 });
});
afterEach(() => {
  cleanup();
  useConnectivityStore.getState().markOnline();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete window.__CLAUDIA_APP__;
});

describe("app headers", () => {
  it("sends X-App-Version and platform only inside the desktop app", async () => {
    const f = vi.fn(() => Promise.resolve(ok({})));
    vi.stubGlobal("fetch", f);
    await api.get("/api/x");
    const first = (f.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
    expect(first["X-App-Version"]).toBeUndefined();

    window.__CLAUDIA_APP__ = { version: "1.2.3", platform: "macos" };
    await api.post("/api/x", {});
    const second = (f.mock.calls[1] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
    expect(second).toMatchObject({ "X-App-Version": "1.2.3", "X-App-Platform": "macos" });
  });
});

describe("offline mode", () => {
  it("marks offline on a network failure and blocks writes without sending", async () => {
    const f = vi.fn(() => Promise.reject(new TypeError("down")));
    vi.stubGlobal("fetch", f);
    await expect(api.get("/api/x")).rejects.toMatchObject({ status: 0, code: "network" });
    expect(useConnectivityStore.getState().online).toBe(false);

    f.mockClear();
    const err = (await api.post("/api/x", { a: 1 }).catch((e: unknown) => e)) as ApiError;
    expect(err).toMatchObject({ status: 0, code: "offline", message: OFFLINE });
    for (const m of [api.patch, api.put]) await expect(m("/api/x", {})).rejects.toMatchObject({ code: "offline" });
    expect(f).not.toHaveBeenCalled();
  });

  it("still sends reads while offline, and any answer brings it back online", async () => {
    useConnectivityStore.getState().markOffline();
    const f = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ error: { code: "unauthenticated", message: "no" } }), { status: 401 })));
    vi.stubGlobal("fetch", f);
    await expect(api.get("/api/x")).rejects.toMatchObject({ status: 401 });
    expect(useConnectivityStore.getState()).toMatchObject({ online: true, reconnects: 1 });
  });

  it("polls /api/health every 15 seconds until it answers, then counts a reconnect", async () => {
    vi.useFakeTimers();
    const f = vi.fn().mockRejectedValueOnce(new TypeError("down")).mockResolvedValue(ok({ ok: true }));
    vi.stubGlobal("fetch", f);
    useConnectivityStore.getState().markOffline();

    await vi.advanceTimersByTimeAsync(RECONNECT_POLL_MS);
    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenLastCalledWith("/api/health", expect.anything());
    expect(useConnectivityStore.getState().online).toBe(false);

    await vi.advanceTimersByTimeAsync(RECONNECT_POLL_MS);
    expect(useConnectivityStore.getState()).toMatchObject({ online: true, reconnects: 1 });

    await vi.advanceTimersByTimeAsync(RECONNECT_POLL_MS * 3);
    expect(f).toHaveBeenCalledTimes(2); // polling stopped
  });

  it("reacts to the browser offline event", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => undefined)));
    window.dispatchEvent(new Event("offline"));
    expect(useConnectivityStore.getState().online).toBe(false);
  });
});

describe("useApi while offline", () => {
  it("keeps the last data on screen and refetches when the connection returns", async () => {
    let n = 0;
    let down = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => (down ? Promise.reject(new TypeError("down")) : Promise.resolve(ok({ n: ++n })))),
    );
    function View() {
      const r = useApi<{ n: number }>("/api/x");
      return createElement("div", null, `n=${r.data?.n ?? "none"} err=${r.error?.code ?? "none"}`);
    }
    const { rerender } = render(createElement(View));
    expect(await screen.findByText("n=1 err=none")).toBeTruthy();

    down = true;
    useConnectivityStore.getState().markOnline(); // no-op while online
    await api.get("/api/x").catch(() => undefined);
    expect(useConnectivityStore.getState().online).toBe(false);
    rerender(createElement(View));

    down = false;
    useConnectivityStore.getState().markOnline();
    expect(await screen.findByText("n=2 err=none")).toBeTruthy();
  });
});
