import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./client";
import { useConnectivityStore } from "./connectivity";
import { useSessionStore } from "./session";

function mockFetch(status: number, body: unknown, raw = false) {
  const fn = vi.fn(() =>
    Promise.resolve(
      new Response(body === undefined ? null : raw ? (body as string) : JSON.stringify(body), { status }),
    ),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("api client", () => {
  it("GETs a relative path and returns parsed JSON", async () => {
    const f = mockFetch(200, { user: { userId: "u1" } });
    expect(await api.get("/api/me")).toEqual({ user: { userId: "u1" } });
    expect(f).toHaveBeenCalledWith("/api/me", expect.objectContaining({ method: "GET" }));
  });

  it("sends JSON bodies for post and patch", async () => {
    const f = mockFetch(200, { ok: true });
    await api.post("/api/x", { a: 1 });
    await api.patch("/api/x/1", { b: 2 });
    const [, postInit] = f.mock.calls[0] as unknown as [string, RequestInit];
    const [, patchInit] = f.mock.calls[1] as unknown as [string, RequestInit];
    expect(postInit.method).toBe("POST");
    expect(postInit.body).toBe('{"a":1}');
    expect(postInit.headers).toMatchObject({ "Content-Type": "application/json" });
    expect(patchInit.method).toBe("PATCH");
    expect(patchInit.body).toBe('{"b":2}');
  });

  it("parses the error shape into ApiError", async () => {
    mockFetch(409, { error: { code: "conflict", message: "Someone else changed this." } });
    const err = await api.post("/api/x", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: "conflict", message: "Someone else changed this." });
  });

  it("handles an error without the standard body", async () => {
    mockFetch(500, "boom", true);
    const err = (await api.get("/api/x").catch((e: unknown) => e)) as ApiError;
    expect(err.status).toBe(500);
    expect(err.code).toBe("error");
  });

  it("reports network failures as status 0", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("fail"))));
    const err = (await api.get("/api/x").catch((e: unknown) => e)) as ApiError;
    expect(err).toMatchObject({ status: 0, code: "network" });
  });

  it("flags a 200 that is not JSON", async () => {
    mockFetch(200, "<html></html>", true);
    const err = (await api.get("/api/me").catch((e: unknown) => e)) as ApiError;
    expect(err).toMatchObject({ status: 200, code: "bad_response" });
  });

  it("returns undefined for an empty body", async () => {
    mockFetch(204, undefined);
    expect(await api.get("/api/x")).toBeUndefined();
  });

  it("refuses anything but relative /api/ paths", async () => {
    const f = mockFetch(200, {});
    await expect(api.get("https://example.com/api/x")).rejects.toThrow();
    await expect(api.get("//example.com/api/x")).rejects.toThrow();
    await expect(api.get("/other")).rejects.toThrow();
    expect(f).not.toHaveBeenCalled();
  });

  describe("signed out", () => {
    beforeEach(() => {
      useSessionStore.getState().reset();
      useConnectivityStore.getState().markOnline();
    });

    it("treats an opaque redirect as signed out, not offline", async () => {
      const fake = { type: "opaqueredirect", status: 0, ok: false, text: () => Promise.resolve("") };
      const f = vi.fn(() => Promise.resolve(fake));
      vi.stubGlobal("fetch", f);
      const err = (await api.get("/api/x").catch((e: unknown) => e)) as ApiError;
      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ status: 401, code: "signed_out", message: "Your session has ended. Sign in again." });
      expect(useSessionStore.getState().signedOut).toBe(true);
      expect(useConnectivityStore.getState().online).toBe(true);
      expect(f).toHaveBeenCalledWith("/api/x", expect.objectContaining({ redirect: "manual" }));
    });

    it("treats a 401 JSON response as signed out", async () => {
      mockFetch(401, { error: { code: "unauthenticated", message: "no" } });
      const err = (await api.get("/api/x").catch((e: unknown) => e)) as ApiError;
      expect(err).toMatchObject({ status: 401, code: "signed_out" });
      expect(useSessionStore.getState().signedOut).toBe(true);
      expect(useConnectivityStore.getState().online).toBe(true);
    });

    it("still marks offline when fetch throws", async () => {
      vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("fail"))));
      await api.get("/api/x").catch(() => undefined);
      expect(useConnectivityStore.getState().online).toBe(false);
      expect(useSessionStore.getState().signedOut).toBe(false);
      useConnectivityStore.getState().markOnline();
    });
  });
});
