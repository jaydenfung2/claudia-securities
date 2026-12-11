import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildRegistry } from "@shell/commands/registry";
import { fixture } from "@shell/commands/fixtures";
import { RegistryContext } from "@shell/registryContext";
import { useFeedbackStore } from "@shell/feedbackStore";
import type { LayoutApi } from "@shell/windows/layoutApi";
import { LayoutsPage } from "./LayoutsPage";

afterEach(cleanup);

const registry = buildRegistry([{ manifest: fixture({ command: "PORT" }) }, { manifest: fixture({ command: "TRADE" }) }]).registry;
const ui = (api: Partial<LayoutApi>) => (
  <RegistryContext.Provider value={registry}>
    <LayoutsPage api={api as LayoutApi} />
  </RegistryContext.Provider>
);

describe("LayoutsPage", () => {
  it("lists saved layouts without _current, and the presets", async () => {
    render(
      ui({
        list: () =>
          Promise.resolve([
            { name: "MINE", version: 1, updatedAt: "2026-12-10T01:00:00.000Z" },
            { name: "_current", version: 1, updatedAt: "2026-12-10T02:00:00.000Z" },
          ]),
      }),
    );
    expect(await screen.findByText("MINE")).toBeTruthy();
    expect(screen.queryByText("_current")).toBeNull();
    expect(screen.getByText("BOOK")).toBeTruthy();
    expect(screen.getByText("REF")).toBeTruthy();
  });

  it("shows a hint when there are none, and an error when the list fails", async () => {
    const { unmount } = render(ui({ list: () => Promise.resolve([]) }));
    expect(await screen.findByText(/No saved layouts yet/)).toBeTruthy();
    unmount();
    render(ui({ list: () => Promise.reject(new Error("x")) }));
    expect(await screen.findByText("Could not load your saved layouts.")).toBeTruthy();
    expect(screen.getByText("BOOK")).toBeTruthy();
  });

  it("clicking a layout loads it", async () => {
    const get = vi.fn(() => Promise.resolve(null));
    render(ui({ list: () => Promise.resolve([{ name: "MINE", version: 1, updatedAt: "2026-12-10T01:00:00.000Z" }]), get }));
    await userEvent.click(await screen.findByText("MINE"));
    expect(get).toHaveBeenCalledWith("MINE");
    await waitFor(() => expect(useFeedbackStore.getState().message).toMatch(/No layout called MINE|not ready/));
  });
});
