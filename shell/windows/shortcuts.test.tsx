import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fixtureRegistry } from "@shell/commands/fixtures";
import { CommandBar } from "@shell/commandBar/CommandBar";
import { RegistryContext } from "@shell/registryContext";
import { setDockController, type DockController } from "./layout";
import { useGlobalKeys } from "./shortcuts";
import { useWindowsStore } from "./windowsStore";

const registry = fixtureRegistry();
function fakeController() {
  const c = {
    capture: vi.fn(),
    apply: vi.fn(),
    reset: vi.fn(),
    toggleMaximise: vi.fn(),
    toggleFloat: vi.fn(),
    focusDirection: vi.fn(),
    moveFocused: vi.fn(),
    resizeFocused: vi.fn(),
    cycleTab: vi.fn(),
  };
  return c satisfies Record<keyof DockController, unknown>;
}

function Harness() {
  useGlobalKeys(registry);
  return (
    <RegistryContext.Provider value={registry}>
      <CommandBar navigate={vi.fn()} />
    </RegistryContext.Provider>
  );
}

let dock: ReturnType<typeof fakeController>;
beforeEach(() => {
  useWindowsStore.getState().reset();
  dock = fakeController();
  setDockController(dock);
});
afterEach(() => {
  cleanup();
  setDockController(null);
});

const press = (init: KeyboardEventInit) => {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    document.body.dispatchEvent(e);
  });
  return e;
};

describe("window keys", () => {
  it("Alt+Arrow focuses and Alt+Shift+Arrow moves, by e.code", () => {
    render(<Harness />);
    press({ altKey: true, code: "ArrowLeft", key: "ArrowLeft" });
    press({ altKey: true, code: "ArrowUp", key: "ArrowUp" });
    press({ altKey: true, shiftKey: true, code: "ArrowRight", key: "ArrowRight" });
    press({ altKey: true, shiftKey: true, code: "ArrowDown", key: "ArrowDown" });
    expect(dock.focusDirection.mock.calls).toEqual([["left"], ["up"]]);
    expect(dock.moveFocused.mock.calls).toEqual([["right"], ["down"]]);
  });

  it("matches the physical key, not the character Option types on a Mac", () => {
    render(<Harness />);
    expect(press({ altKey: true, code: "KeyM", key: "µ" }).defaultPrevented).toBe(true);
    press({ altKey: true, code: "KeyF", key: "ƒ" });
    press({ altKey: true, code: "Equal", key: "≠" });
    press({ altKey: true, code: "Minus", key: "–" });
    press({ altKey: true, code: "BracketLeft", key: "“" });
    press({ altKey: true, code: "BracketRight", key: "‘" });
    expect(dock.toggleMaximise).toHaveBeenCalledTimes(1);
    expect(dock.toggleFloat).toHaveBeenCalledTimes(1);
    expect(dock.resizeFocused.mock.calls).toEqual([[0.1], [-0.1]]);
    expect(dock.cycleTab.mock.calls).toEqual([[-1], [1]]);
  });

  it("works from inside the command bar input and does not type into it", async () => {
    const { getByLabelText } = render(<Harness />);
    const input = getByLabelText("Command") as HTMLInputElement;
    const user = userEvent.setup();
    await user.click(input);
    await user.keyboard("{Alt>}m{/Alt}");
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(dock.toggleMaximise).toHaveBeenCalledTimes(1);
    expect(dock.focusDirection).toHaveBeenCalledWith("right");
    expect(input.value).toBe("");
  });

  it("ignores keys without Alt, or with Ctrl or Meta", () => {
    render(<Harness />);
    press({ code: "KeyM", key: "m" });
    press({ altKey: true, ctrlKey: true, code: "KeyM" });
    press({ altKey: true, metaKey: true, code: "ArrowLeft" });
    press({ altKey: true, shiftKey: true, code: "KeyM" });
    for (const fn of Object.values(dock)) expect(fn).not.toHaveBeenCalled();
  });

  it("does nothing, harmlessly, when no dock is mounted", () => {
    setDockController(null);
    render(<Harness />);
    expect(() => press({ altKey: true, code: "KeyM" })).not.toThrow();
  });

  it("Alt+D duplicates focused window and Ctrl+Shift+T reopens last closed", () => {
    render(<Harness />);
    let id = "";
    act(() => {
      id = useWindowsStore.getState().openWindow({ content: { kind: "search", text: "DUP" } });
    });
    expect(press({ altKey: true, code: "KeyD", key: "∂" }).defaultPrevented).toBe(true);
    expect(useWindowsStore.getState().windows).toHaveLength(2);
    expect(useWindowsStore.getState().windows[1]?.content).toEqual({ kind: "search", text: "DUP" });

    act(() => {
      useWindowsStore.getState().closeWindow(id);
    });
    expect(useWindowsStore.getState().windows).toHaveLength(1);
    expect(press({ ctrlKey: true, shiftKey: true, code: "KeyT", key: "T" }).defaultPrevented).toBe(true);
    expect(useWindowsStore.getState().windows).toHaveLength(2);
  });

  it("Ctrl+W prevents default and closes the focused window from page or command bar", async () => {
    const { getByLabelText } = render(<Harness />);
    act(() => {
      useWindowsStore.getState().openWindow({ content: { kind: "search", text: "ONE" } });
      useWindowsStore.getState().openWindow({ content: { kind: "search", text: "TWO" } });
    });
    expect(useWindowsStore.getState().windows).toHaveLength(2);

    const e1 = press({ ctrlKey: true, code: "KeyW", key: "w" });
    expect(e1.defaultPrevented).toBe(true);
    expect(useWindowsStore.getState().windows).toHaveLength(1);

    const input = getByLabelText("Command") as HTMLInputElement;
    input.focus();
    const e2 = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ctrlKey: true, code: "KeyW", key: "w" });
    act(() => {
      input.dispatchEvent(e2);
    });
    expect(e2.defaultPrevented).toBe(true);
    expect(useWindowsStore.getState().windows).toHaveLength(0);

    // Safely prevents default when no window is focused.
    const e3 = press({ ctrlKey: true, code: "KeyW", key: "w" });
    expect(e3.defaultPrevented).toBe(true);
    expect(useWindowsStore.getState().windows).toHaveLength(0);
  });

  it("does not close the focused window on Escape when a modal dialog is open", () => {
    render(
      <>
        <Harness />
        <div role="dialog" aria-modal="true" aria-label="Details">
          Modal content
        </div>
      </>,
    );
    act(() => {
      useWindowsStore.getState().openWindow({ content: { kind: "search", text: "KEEP" } });
    });
    expect(useWindowsStore.getState().windows).toHaveLength(1);
    const e = press({ key: "Escape", code: "Escape" });
    expect(e.defaultPrevented).toBe(false);
    expect(useWindowsStore.getState().windows).toHaveLength(1);
  });
});
