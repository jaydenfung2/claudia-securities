import { describe, expect, it } from "vitest";
import { cleanup, render, screen, act } from "@testing-library/react";
import { createElement } from "react";
import { api, ApiError } from "../api/client";
import { useApi } from "../api/useApi";
import { useConnectivityStore } from "../api/connectivity";
import { useSessionStore } from "../api/session";
import { PlatformNetworkError } from "../platform";
import { startLocalData } from "./index";
import { registerLocalRoutes } from "./router";
import { bumpLocalVersion } from "./store";
import { syncNow } from "./sync";
import { useFreshLocalEnv } from "./setup";
import { json, ME, sec, syncResponse } from "./testUtils";

const env = useFreshLocalEnv();

const nonSync = () => env.platform().serverCalls.filter((c) => !c.path.startsWith("/api/sync"));

describe("api client with the local layer", () => {
  it("answers matched GETs locally and sends everything else to the platform server", async () => {
    env.platform().onServer = (c) => (c.path.startsWith("/api/sync") ? json(syncResponse({ securities: [sec("s1", "MSFT", "Microsoft")] })) : json({ hello: "server" }));
    await startLocalData(ME);
    await syncNow();
    expect(await api.get<unknown[]>("/api/securities")).toHaveLength(1);
    expect(nonSync()).toHaveLength(0);

    expect(await api.get("/api/me")).toEqual({ hello: "server" });
    expect(nonSync().map((c) => `${c.method} ${c.path}`)).toEqual(["GET /api/me"]);
  });

  it("passes ApiError from a handler through unchanged", async () => {
    env.platform().onServer = () => json(syncResponse());
    await startLocalData(ME);
    await syncNow();
    const err = (await api.get("/api/securities/resolve/NOPE").catch((e: unknown) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 404, code: "not_found", message: "No such security." });
    expect(nonSync()).toHaveLength(0);
  });

  it("a handler that crashes (not an ApiError) falls back to the server", async () => {
    registerLocalRoutes([
      {
        pattern: "/api/boom",
        handler: async () => {
          throw new Error("broken db");
        },
      },
    ]);
    env.platform().onServer = () => json({ from: "server" });
    expect(await api.get("/api/boom")).toEqual({ from: "server" });
  });

  it("sends writes to the server with JSON body and headers, then syncs", async () => {
    env.platform().onServer = (c) => (c.path.startsWith("/api/sync") ? json(syncResponse()) : json({ ok: true }, 201));
    await startLocalData(ME);
    await syncNow();
    env.platform().serverCalls.length = 0;
    window.__CLAUDIA_APP__ = { version: "9.9.9", platform: "linux" };
    try {
      expect(await api.post("/api/trades", { a: 1 })).toEqual({ ok: true });
    } finally {
      delete window.__CLAUDIA_APP__;
    }
    const [write] = env.platform().serverCalls;
    expect(write).toMatchObject({ method: "POST", path: "/api/trades", body: '{"a":1}' });
    expect(write?.headers).toMatchObject({ "Content-Type": "application/json", "X-App-Version": "9.9.9", "X-App-Platform": "linux" });
    await new Promise((r) => setTimeout(r, 30));
    expect(env.platform().serverCalls.some((c) => c.path.startsWith("/api/sync"))).toBe(true);
  });

  it("does not sync after a failed write, and writes stay off while offline", async () => {
    env.platform().onServer = (c) => (c.path.startsWith("/api/sync") ? json(syncResponse()) : json({ error: { code: "conflict", message: "no" } }, 409));
    await startLocalData(ME);
    await syncNow();
    env.platform().serverCalls.length = 0;
    await expect(api.post("/api/x", {})).rejects.toMatchObject({ status: 409, code: "conflict" });
    await new Promise((r) => setTimeout(r, 20));
    expect(env.platform().serverCalls).toHaveLength(1);

    useConnectivityStore.getState().markOffline();
    env.platform().serverCalls.length = 0;
    await expect(api.patch("/api/x/1", {})).rejects.toMatchObject({ status: 0, code: "offline" });
    expect(env.platform().serverCalls).toHaveLength(0);
  });

  it("maps platform failures: no answer to a network error, 401 to signed out", async () => {
    env.platform().onServer = () => {
      throw new PlatformNetworkError();
    };
    await expect(api.get("/api/x")).rejects.toMatchObject({ status: 0, code: "network" });
    expect(useConnectivityStore.getState().online).toBe(false);
    env.platform().onServer = () => ({ status: 401, body: "", contentType: null });
    await expect(api.get("/api/x")).rejects.toMatchObject({ status: 401, code: "signed_out" });
    expect(useSessionStore.getState().signedOut).toBe(true);
  });

  it("useApi re-reads local paths when the local version changes, without a loading state", async () => {
    let rows = [sec("s1", "MSFT", "Microsoft")];
    env.platform().onServer = (c) => (c.path.startsWith("/api/sync") ? json(syncResponse({ securities: rows })) : json({}));
    await startLocalData(ME);
    await syncNow();
    const seen: { n: number | null; loading: boolean }[] = [];
    function Probe() {
      const { data, loading } = useApi<unknown[]>("/api/securities");
      seen.push({ n: data ? data.length : null, loading });
      return createElement("div", null, data ? `rows:${data.length}` : "none");
    }
    render(createElement(Probe));
    expect(await screen.findByText("rows:1")).toBeTruthy();
    seen.length = 0;
    rows = [sec("s1", "MSFT", "Microsoft"), sec("s2", "AAPL", "Apple")];
    await act(async () => {
      await syncNow({ fresh: true });
    });
    expect(await screen.findByText("rows:2")).toBeTruthy();
    expect(seen.some((s) => s.loading)).toBe(false);
    expect(seen.every((s) => s.n !== null)).toBe(true);
    // A version bump does not re-ask the server for a server path.
    function ServerProbe() {
      const { data } = useApi<{ ok: boolean }>("/api/me");
      return createElement("div", null, data ? "me" : "no-me");
    }
    cleanup();
    env.platform().onServer = () => json({ ok: true });
    render(createElement(ServerProbe));
    expect(await screen.findByText("me")).toBeTruthy();
    env.platform().serverCalls.length = 0;
    await act(async () => bumpLocalVersion());
    expect(env.platform().serverCalls).toHaveLength(0);
  });
});
