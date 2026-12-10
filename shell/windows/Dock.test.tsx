import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { fixtureRegistry } from "@shell/commands/fixtures";
import { RegistryContext } from "@shell/registryContext";
import { Dock } from "./Dock";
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
  useWindowsStore.getState().reset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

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
});
