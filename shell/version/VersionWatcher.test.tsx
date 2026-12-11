import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { BUILD_ID } from "@shared/build/buildId";
import { evaluateVersion, VERSION_CHECK_INTERVAL_MS } from "./versionCheck";
import { VersionWatcher } from "./VersionWatcher";

let meta: { buildId: string; minAppVersion: string };
let fetchFn: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  meta = { buildId: BUILD_ID, minAppVersion: "0.0.0" };
  fetchFn = vi.fn(() => Promise.resolve(new Response(JSON.stringify(meta), { status: 200 })));
  vi.stubGlobal("fetch", fetchFn);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete window.__CLAUDIA_APP__;
});

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

describe("evaluateVersion", () => {
  it("never offers a reload for screens bundled in the app, but still blocks a too-old app", () => {
    const meta = { buildId: "server", minAppVersion: "0.3.0" };
    expect(evaluateVersion(meta, "local", "0.2.0", true)).toEqual({ updateAvailable: false, appTooOld: true });
    expect(evaluateVersion({ ...meta, minAppVersion: "0.0.0" }, "local", "0.2.0", true).updateAvailable).toBe(false);
  });

  it("flags a different build", () => {
    expect(evaluateVersion({ buildId: "b", minAppVersion: "0.0.0" }, "a", null).updateAvailable).toBe(true);
    expect(evaluateVersion({ buildId: "a", minAppVersion: "0.0.0" }, "a", null).updateAvailable).toBe(false);
  });
  it("ignores minAppVersion in a browser and enforces it in the app", () => {
    const m = { buildId: "a", minAppVersion: "2.0.0" };
    expect(evaluateVersion(m, "a", null).appTooOld).toBe(false);
    expect(evaluateVersion(m, "a", "1.9.9").appTooOld).toBe(true);
    expect(evaluateVersion(m, "a", "2.0.0").appTooOld).toBe(false);
  });
});

describe("VersionWatcher", () => {
  it("shows nothing when the build matches", async () => {
    render(<VersionWatcher />);
    await flush();
    expect(screen.queryByText("A new version is available.")).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("shows the banner with Reload when a newer build appears on the 10 minute check", async () => {
    render(<VersionWatcher />);
    await flush();
    meta = { ...meta, buildId: "newer" };
    await act(async () => { await vi.advanceTimersByTimeAsync(VERSION_CHECK_INTERVAL_MS); });
    expect(screen.getByText("A new version is available.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
  });

  it("checks on focus at most once a minute", async () => {
    render(<VersionWatcher />);
    await flush();
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("blocks an app that is too old, and ignores minAppVersion in a browser", async () => {
    meta = { buildId: BUILD_ID, minAppVersion: "2.0.0" };
    const { unmount } = render(<VersionWatcher />);
    await flush();
    expect(screen.queryByRole("alert")).toBeNull();
    unmount();

    window.__CLAUDIA_APP__ = { version: "1.0.0", platform: "linux" };
    render(<VersionWatcher />);
    await flush();
    expect(screen.getByRole("alert").textContent).toBe(
      "Please update Claudia Securities to keep using it. Restart the app to install the latest version.",
    );
  });
});
