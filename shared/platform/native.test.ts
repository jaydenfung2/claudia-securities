import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlatform, PlatformNetworkError, setPlatformForTests } from "./index";
import { listenForSignIn, nativePlatform, signIn, signOut, SIGNED_IN_EVENT } from "./native";

const invoke = vi.fn();
const listen = vi.fn(() => Promise.resolve(() => {}));

beforeEach(() => {
  invoke.mockReset();
  listen.mockClear();
  window.__TAURI__ = { core: { invoke }, event: { listen } };
});

afterEach(() => {
  delete window.__TAURI__;
  delete window.__CLAUDIA_APP__;
  setPlatformForTests(null);
});

describe("nativePlatform", () => {
  it("maps server() to server_request and passes the response through", async () => {
    invoke.mockResolvedValue({ status: 200, body: "{}", contentType: "application/json" });
    const res = await nativePlatform.server("POST", "/api/x", '{"a":1}', { "Content-Type": "application/json" });
    expect(invoke).toHaveBeenCalledWith("server_request", { method: "POST", path: "/api/x", body: '{"a":1}', headers: { "Content-Type": "application/json" } });
    expect(res).toEqual({ status: 200, body: "{}", contentType: "application/json" });
  });

  it("leaves out body and headers when absent", async () => {
    invoke.mockResolvedValue({ status: 204, body: "", contentType: null });
    await nativePlatform.server("GET", "/api/meta");
    expect(invoke).toHaveBeenCalledWith("server_request", { method: "GET", path: "/api/meta" });
  });

  it("maps external(), externalStatus() and setContactEmail()", async () => {
    invoke.mockResolvedValueOnce({ status: 200, body: "[]", contentType: null });
    await nativePlatform.external("sec-data", "/submissions/CIK0000320193.json");
    expect(invoke).toHaveBeenLastCalledWith("external_get", { source: "sec-data", path: "/submissions/CIK0000320193.json" });

    invoke.mockResolvedValueOnce({ twelvedata: false });
    expect(await nativePlatform.externalStatus()).toEqual({ twelvedata: false });
    expect(invoke).toHaveBeenLastCalledWith("external_status", undefined);

    invoke.mockResolvedValueOnce(null);
    await nativePlatform.setContactEmail("a@b.com");
    expect(invoke).toHaveBeenLastCalledWith("set_contact_email", { email: "a@b.com" });

    invoke.mockResolvedValueOnce(null);
    await nativePlatform.openExternal?.("https://example.com/news");
    expect(invoke).toHaveBeenLastCalledWith("open_url", { url: "https://example.com/news" });
  });

  it('turns the native "network" error into PlatformNetworkError', async () => {
    invoke.mockRejectedValue("network");
    await expect(nativePlatform.server("GET", "/api/x")).rejects.toBeInstanceOf(PlatformNetworkError);
    await expect(nativePlatform.external("twelvedata", "/quote")).rejects.toBeInstanceOf(PlatformNetworkError);
  });

  it("keeps other native errors as readable Errors", async () => {
    invoke.mockRejectedValue("SEC data needs a contact email.");
    const err = await nativePlatform.external("sec-www", "/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(PlatformNetworkError);
    expect((err as Error).message).toBe("SEC data needs a contact email.");
  });

  it("fails clearly outside the app", async () => {
    delete window.__TAURI__;
    await expect(nativePlatform.externalStatus()).rejects.toThrow(/native layer/);
  });
});

describe("helpers and registration", () => {
  it("signIn and signOut call the native commands", async () => {
    invoke.mockResolvedValue(undefined);
    await signIn();
    expect(invoke).toHaveBeenLastCalledWith("sign_in", undefined);
    await signOut();
    expect(invoke).toHaveBeenLastCalledWith("sign_out", undefined);
  });

  it("reloads on the signed-in event", () => {
    const reload = vi.fn();
    listenForSignIn(reload);
    expect(listen).toHaveBeenCalledWith(SIGNED_IN_EVENT, reload);
  });

  it("is chosen by getPlatform only when the app is bundled", () => {
    setPlatformForTests(null);
    expect(getPlatform().kind).toBe("web");
    window.__CLAUDIA_APP__ = { version: "0.1.0", platform: "macos", bundled: true };
    setPlatformForTests(null);
    // The factory registered by native.ts is read at first use after a reset.
    expect(getPlatform().kind).toBe("app");
  });
});

describe("allowedHeaders", () => {
  it("drops headers the native layer owns and keeps the rest", async () => {
    const { allowedHeaders } = await import("./native");
    expect(
      allowedHeaders({ Accept: "application/json", "Content-Type": "application/json", "X-App-Version": "1", "x-app-platform": "macos", Cookie: "a=b", "CF-Access-Token": "t" }),
    ).toEqual({ Accept: "application/json", "Content-Type": "application/json" });
  });
});
