import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WindowState } from "@shell/windows/windowTypes";
import {
  _resetSyncForTests,
  broadcastDockBack,
  broadcastTicker,
  encodePopoutPath,
  isPopoutLocation,
  makePopoutLabel,
  parsePopoutParams,
  popOutWindow,
  subscribeSync,
} from "./syncChannel";

const sampleWin: WindowState = {
  id: "w7",
  content: { kind: "open", command: "PORT", subpage: "", options: { view: "BOOK" } },
  ticker: "MSFT",
  takesTicker: true,
  linkGroup: 2,
};

beforeEach(() => {
  _resetSyncForTests();
});

afterEach(() => {
  _resetSyncForTests();
  vi.restoreAllMocks();
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
});

describe("popout syncChannel", () => {
  it("encodes and parses pop-out paths and rejects invalid ones", () => {
    const path = encodePopoutPath(sampleWin, "popout-w7-abc", "dark");
    expect(path.startsWith("/popout/?")).toBe(true);
    const url = new URL(`http://localhost${path}`);
    expect(isPopoutLocation(url)).toBe(true);
    const parsed = parsePopoutParams(url);
    expect(parsed).toEqual({ window: sampleWin, label: "popout-w7-abc", theme: "dark" });

    expect(isPopoutLocation({ pathname: "/" })).toBe(false);
    expect(parsePopoutParams({ pathname: "/popout/", search: "?w=not-json" })).toBeNull();
    expect(parsePopoutParams({ pathname: "/popout/", search: "?w=%7B%22bad%22%3Atrue%7D" })).toBeNull();
  });

  it("generates safe ASCII popout labels starting with popout-", () => {
    const label = makePopoutLabel("w7:foo/bar baz");
    expect(label).toMatch(/^popout-[a-zA-Z0-9_-]+$/);
    expect(label.length).toBeLessThanOrEqual(64);
  });

  it("uses Tauri invoke open_popout_window when available, else falls back to window.open", async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    (window as unknown as { __TAURI__: unknown }).__TAURI__ = { core: { invoke } };
    const popped = vi.fn();
    const ok = await popOutWindow(sampleWin, { theme: "dark", onPoppedOut: popped });
    expect(ok).toBe(true);
    expect(popped).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(
      "open_popout_window",
      expect.objectContaining({
        label: expect.stringMatching(/^popout-/),
        title: "PORT MSFT",
        path: expect.stringMatching(/^\/popout\/\?/),
        width: 920,
        height: 640,
      }),
    );

    delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
    const openSpy = vi.spyOn(window, "open").mockReturnValue({} as Window);
    const poppedBrowser = vi.fn();
    const okBrowser = await popOutWindow(sampleWin, { onPoppedOut: poppedBrowser });
    expect(okBrowser).toBe(true);
    expect(openSpy).toHaveBeenCalled();
    expect(poppedBrowser).toHaveBeenCalledTimes(1);

    openSpy.mockReturnValue(null);
    const poppedBlocked = vi.fn();
    expect(await popOutWindow(sampleWin, { onPoppedOut: poppedBlocked })).toBe(false);
    expect(poppedBlocked).not.toHaveBeenCalled();
  });

  it("delivers messages across BroadcastChannel instances and deduplicates by msgId", async () => {
    const seen: unknown[] = [];
    const off = subscribeSync((msg) => seen.push(msg));
    // Self-published messages are marked seen so echoes are skipped.
    broadcastTicker(2, "NVDA");
    broadcastDockBack(sampleWin);
    expect(seen).toHaveLength(0);

    // Messages from another window arrive cleanly and duplicates are ignored.
    const foreign = new BroadcastChannel("claudia-terminal-sync");
    foreign.postMessage({ type: "ticker-change", linkGroup: 1, ticker: "AAPL", msgId: "ext-1" });
    foreign.postMessage({ type: "ticker-change", linkGroup: 1, ticker: "AAPL", msgId: "ext-1" });
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toEqual([{ type: "ticker-change", linkGroup: 1, ticker: "AAPL", msgId: "ext-1" }]);
    foreign.close();
    off();
  });
});
