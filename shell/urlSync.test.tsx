import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { fixtureRegistry } from "@shell/commands/fixtures";
import { urlForFocused, useUrlSync } from "./urlSync";
import { useWindowsStore } from "./windows/windowsStore";

const registry = fixtureRegistry();
function Probe() {
  useUrlSync(registry);
  return null;
}

beforeEach(() => {
  useWindowsStore.getState().reset();
  window.history.replaceState(null, "", "/");
});
afterEach(cleanup);

describe("URL sync", () => {
  it("opens the window named by the URL on first load", () => {
    window.history.replaceState(null, "", "/opts/MSFT/chain?exp=Jan27");
    render(<Probe />);
    const w = useWindowsStore.getState().windows;
    expect(w).toHaveLength(1);
    expect(w[0]?.content).toMatchObject({ command: "OPTS", subpage: "CHAIN", options: { exp: "Jan27" } });
    expect(w[0]?.ticker).toBe("MSFT");
    expect(window.location.pathname + window.location.search).toBe("/opts/MSFT/chain?exp=Jan27");
  });

  it("opens a deep link into an already restored layout, without duplicating a window that matches", () => {
    const s = useWindowsStore.getState();
    s.openWindow({ content: { kind: "help", command: null } });
    window.history.replaceState(null, "", "/opts/MSFT/chain");
    const first = render(<Probe />);
    expect(useWindowsStore.getState().windows).toHaveLength(2);
    expect(useWindowsStore.getState().focusedId).toBe(useWindowsStore.getState().windows[1]?.id);
    first.unmount();
    // A second run (StrictMode, or a restored copy of the same window) focuses it instead.
    useWindowsStore.getState().focusByIndex(1);
    render(<Probe />);
    expect(useWindowsStore.getState().windows).toHaveLength(2);
    expect(useWindowsStore.getState().focusedId).toBe(useWindowsStore.getState().windows[1]?.id);
  });

  it("follows the focused window and resets to / for built-in pages", () => {
    render(<Probe />);
    const s = useWindowsStore.getState();
    s.openWindow({ content: { kind: "open", command: "HEDGE", subpage: "PUTS", options: {} }, ticker: "LLY", takesTicker: true });
    expect(window.location.pathname).toBe("/hedge/LLY/puts");
    s.openWindow({ content: { kind: "help", command: null } });
    expect(window.location.pathname).toBe("/");
    expect(urlForFocused()).toBe("/");
  });
});
