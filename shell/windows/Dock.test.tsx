import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { fixtureRegistry } from "@shell/commands/fixtures";
import { RegistryContext } from "@shell/registryContext";
import { Dock } from "./Dock";
import { LAYOUT_STORAGE_KEY } from "./layoutSync";
import { getDockController, isLayoutRecord, onLayoutChange } from "./layout";
import { useWindowsStore } from "./windowsStore";

// Dockview measures with ResizeObserver, which jsdom lacks. Layout sizes are
// zero here, so this only checks that panels mount and unmount with the store.
class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  window.localStorage.clear();
  useWindowsStore.getState().reset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = (mode?: "split" | "tab" | "replace", text = "ZZ") =>
  useWindowsStore.getState().openWindow({ content: { kind: "search", text }, mode });
const groups = () => document.querySelectorAll(".dv-groupview").length;

function ui() {
  return (
    <RegistryContext.Provider value={fixtureRegistry()}>
      <Dock />
    </RegistryContext.Provider>
  );
}

describe("Dock", () => {
  it("shows the empty state, then a window per store entry, and removes closed ones", () => {
    render(ui());
    expect(screen.getByText(/No windows open/)).toBeTruthy();
    let a = "";
    act(() => {
      a = useWindowsStore.getState().openWindow({ content: { kind: "help", command: null } });
      useWindowsStore.getState().openWindow({ content: { kind: "search", text: "ZZ" } });
    });
    expect(screen.queryByText(/No windows open/)).toBeNull();
    expect(document.querySelectorAll("[data-window-id]").length).toBe(2);
    act(() => useWindowsStore.getState().closeWindow(a));
    expect(document.querySelectorAll("[data-window-id]").length).toBe(1);
    expect(screen.getByText("Searched: ZZ")).toBeTruthy();
  });

  it("closing from the chrome removes the window", () => {
    render(ui());
    act(() => {
      useWindowsStore.getState().openWindow({ content: { kind: "help", command: null } });
    });
    act(() => screen.getByRole("button", { name: "Close window" }).click());
    expect(useWindowsStore.getState().windows).toHaveLength(0);
  });

  it("shows the window title bar as the tab, with the controller registered", () => {
    render(ui());
    expect(getDockController()).not.toBeNull();
    act(() => {
      open();
    });
    expect(document.querySelectorAll(".dv-tab .win__title")).toHaveLength(1);
    expect(screen.getByLabelText(/^Link group|^No link group/)).toBeTruthy();
    cleanup();
    expect(getDockController()).toBeNull();
  });

  it("split makes a new group, tab joins the focused window's group, replace keeps one window", async () => {
    render(ui());
    act(() => {
      open();
    });
    expect(groups()).toBe(1);
    act(() => {
      open("split");
    });
    expect(groups()).toBe(2);
    act(() => {
      open("tab");
    });
    expect(groups()).toBe(2);
    expect(document.querySelectorAll(".dv-tab")).toHaveLength(3);
    act(() => {
      open("replace", "NEW");
    });
    expect(useWindowsStore.getState().windows).toHaveLength(3);
    expect(document.querySelectorAll(".dv-tab")).toHaveLength(3);
    expect(screen.getByText("Searched: NEW")).toBeTruthy();
  });

  it("a panel's window is not closed when it is only moved between groups", async () => {
    render(ui());
    act(() => {
      open();
      open("split");
    });
    const [a, b] = useWindowsStore.getState().windows;
    const ctl = getDockController();
    act(() => ctl?.moveFocused("left"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(useWindowsStore.getState().windows.map((w) => w.id)).toEqual([a?.id, b?.id]);
  });

  it("capture and apply round trip through Dockview", () => {
    render(ui());
    act(() => {
      open();
      open("split");
      open("tab");
    });
    const rec = getDockController()?.capture();
    expect(isLayoutRecord(rec)).toBe(true);
    expect(rec?.windows).toHaveLength(3);
    const before = JSON.stringify(useWindowsStore.getState().windows);

    act(() => getDockController()?.reset());
    expect(useWindowsStore.getState().windows).toHaveLength(0);
    expect(document.querySelectorAll(".dv-tab")).toHaveLength(0);

    act(() => {
      if (rec) getDockController()?.apply(rec);
    });
    expect(JSON.stringify(useWindowsStore.getState().windows)).toBe(before);
    expect(document.querySelectorAll(".dv-tab")).toHaveLength(3);
    expect(groups()).toBe(2);
    expect(useWindowsStore.getState().focusedId).toBe(rec?.focusedId);
    // New ids continue after the restored ones.
    let fresh = "";
    act(() => {
      fresh = open();
    });
    expect(rec?.windows.map((w) => w.id)).not.toContain(fresh);
  });

  it("apply throws on a malformed record and leaves no half-restored windows", () => {
    render(ui());
    act(() => {
      open();
    });
    expect(() => getDockController()?.apply({ version: 1 } as never)).toThrow(Error);
    expect(useWindowsStore.getState().windows).toHaveLength(1);
  });

  it("maximise toggles and float docks again", () => {
    render(ui());
    act(() => {
      open();
      open("split");
    });
    const ctl = getDockController();
    const changed = vi.fn();
    const off = onLayoutChange(changed);
    act(() => ctl?.toggleMaximise());
    expect(changed).toHaveBeenCalled(); // Dockview reported the maximise
    const afterMax = changed.mock.calls.length;
    act(() => ctl?.toggleMaximise());
    expect(changed.mock.calls.length).toBeGreaterThan(afterMax); // and the restore
    off();
    act(() => ctl?.toggleFloat());
    expect(document.querySelector(".dv-resize-container")).toBeTruthy();
    act(() => ctl?.toggleFloat());
    expect(useWindowsStore.getState().windows).toHaveLength(2);
  });

  describe("autosave", () => {
    it("writes the layout one second after a change", () => {
      vi.useFakeTimers();
      render(ui());
      act(() => {
        open();
      });
      expect(window.localStorage.getItem(LAYOUT_STORAGE_KEY)).toBeNull();
      act(() => {
        vi.advanceTimersByTime(999);
      });
      expect(window.localStorage.getItem(LAYOUT_STORAGE_KEY)).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      const saved = JSON.parse(window.localStorage.getItem(LAYOUT_STORAGE_KEY) ?? "null") as { savedAt: number; record: unknown };
      expect(typeof saved.savedAt).toBe("number");
      expect(isLayoutRecord(saved.record)).toBe(true);
    });

    it("restores a saved layout on mount, before anything else opens", () => {
      vi.useFakeTimers();
      const first = render(ui());
      act(() => {
        open();
        open("tab", "TWO");
      });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      first.unmount();
      useWindowsStore.getState().reset();
      render(ui());
      expect(useWindowsStore.getState().windows).toHaveLength(2);
      expect(document.querySelectorAll(".dv-tab")).toHaveLength(2);
    });

    it("ignores and removes a corrupt or invalid record", () => {
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, "{nope");
      render(ui());
      expect(window.localStorage.getItem(LAYOUT_STORAGE_KEY)).toBeNull();
      cleanup();
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ version: 1, dock: {}, windows: "x" }));
      render(ui());
      expect(window.localStorage.getItem(LAYOUT_STORAGE_KEY)).toBeNull();
      expect(useWindowsStore.getState().windows).toHaveLength(0);
    });

    it("removes a record whose dock part cannot be restored", () => {
      const rec = {
        version: 1,
        dock: { grid: { root: { type: "leaf", data: "bad" }, width: 1, height: 1, orientation: "HORIZONTAL" }, panels: {} },
        windows: [{ id: "w1", content: { kind: "help", command: null }, ticker: null, takesTicker: false, linkGroup: 0 }],
        tickers: { 0: null, 1: null, 2: null, 3: null, 4: null },
        focusedId: "w1",
      };
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(rec));
      expect(() => render(ui())).not.toThrow();
    });

    it("is a harmless no-op where localStorage throws", () => {
      vi.useFakeTimers();
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
        throw new Error("blocked");
      });
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("blocked");
      });
      render(ui());
      act(() => {
        open();
      });
      expect(() => {
        act(() => {
          vi.advanceTimersByTime(2000);
        });
      }).not.toThrow();
      expect(useWindowsStore.getState().windows).toHaveLength(1);
    });
  });
});
