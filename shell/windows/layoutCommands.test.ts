import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@shared/api/client";
import type { ParseResult } from "@shell/commands/parse";
import { buildRegistry } from "@shell/commands/registry";
import { fixture } from "@shell/commands/fixtures";
import { execute } from "@shell/commandBar/execute";
import { useFeedbackStore } from "@shell/feedbackStore";
import type { DockController, LayoutRecord } from "./layout";
import type { LayoutApi } from "./layoutApi";
import { useWindowsStore } from "./windowsStore";

const TICKERS = { 0: null, 1: null, 2: null, 3: null, 4: null } as const;
const rec: LayoutRecord = {
  version: 1,
  dock: { grid: {} },
  windows: [{ id: "w1", content: { kind: "help", command: null }, ticker: null, takesTicker: false, linkGroup: 0 }],
  tickers: { ...TICKERS },
  focusedId: "w1",
};
const registry = buildRegistry([{ manifest: fixture({ command: "PORT", group: "reference" }) }, { manifest: fixture({ command: "TRADE" }) }]).registry;

function mocks() {
  const api = {
    list: vi.fn(),
    get: vi.fn(() => Promise.resolve(null)),
    put: vi.fn(() => Promise.resolve({ name: "X", version: 1, updatedAt: "" })),
    remove: vi.fn(() => Promise.resolve(true)),
    putOnExit: vi.fn(),
  };
  const controller = {
    capture: vi.fn(() => rec),
    apply: vi.fn(),
    reset: vi.fn(() => useWindowsStore.getState().reset()),
  };
  return { api, controller };
}

async function layout(args: string[], m = mocks()) {
  const result: ParseResult = { kind: "shell", command: "LAYOUT", args };
  execute(result, { registry, layoutApi: m.api as unknown as LayoutApi, controller: m.controller as unknown as DockController });
  await vi.waitFor(() => expect(useFeedbackStore.getState().message).not.toBe(""));
  return m;
}
const message = () => useFeedbackStore.getState().message;
const kind = () => useFeedbackStore.getState().kind;

beforeEach(() => {
  useWindowsStore.getState().reset();
  useFeedbackStore.getState().clear();
});

describe("LAYOUT", () => {
  it("with no words opens the layouts list window", () => {
    const m = mocks();
    execute({ kind: "shell", command: "LAYOUT", args: [] }, { registry, layoutApi: m.api as unknown as LayoutApi });
    expect(useWindowsStore.getState().windows.map((w) => w.content)).toEqual([{ kind: "layouts" }]);
  });

  it("SAVE captures and puts the layout, upper-cased", async () => {
    const m = await layout(["SAVE", "mydesk"]);
    expect(m.api.put).toHaveBeenCalledWith("MYDESK", rec);
    expect(message()).toBe("Layout MYDESK saved");
    expect(kind()).toBe("notice");
  });

  it.each([
    [["SAVE"], /takes one name/],
    [["SAVE", "A", "B"], /takes one name/],
    [["SAVE", "my-desk"], /1 to 20 letters and digits/],
    [["SAVE", "A".repeat(21)], /1 to 20 letters and digits/],
    [["SAVE", "reset"], /cannot be SAVE, DELETE or RESET/],
    [["SAVE", "delete"], /cannot be SAVE, DELETE or RESET/],
  ])("SAVE %j is refused", async (args, text) => {
    const m = await layout(args);
    expect(m.api.put).not.toHaveBeenCalled();
    expect(kind()).toBe("error");
    expect(message()).toMatch(text);
  });

  it("SAVE reports a failed save", async () => {
    const m = mocks();
    m.api.put.mockRejectedValue(new ApiError(500, "error", "Request failed (500)."));
    await layout(["SAVE", "A"], m);
    expect(kind()).toBe("error");
    expect(message()).toBe("Request failed (500).");
  });

  it("loading prefers the person's own layout over a preset", async () => {
    const m = mocks();
    m.api.get.mockResolvedValue({ name: "BOOK", version: 1, body: rec, updatedAt: "x" } as never);
    await layout(["book"], m);
    expect(m.api.get).toHaveBeenCalledWith("BOOK");
    expect(m.controller.apply).toHaveBeenCalledWith(rec);
    expect(m.controller.reset).not.toHaveBeenCalled();
    expect(message()).toBe("Layout BOOK loaded");
  });

  it("loading falls back to the preset", async () => {
    const m = await layout(["BOOK"]);
    expect(m.controller.reset).toHaveBeenCalled();
    expect(useWindowsStore.getState().windows.map((w) => (w.content.kind === "open" ? w.content.command : ""))).toEqual([
      "PORT",
      "TRADE",
    ]);
    expect(message()).toBe("Layout BOOK loaded");
  });

  it("loading a preset still works when the server cannot be reached", async () => {
    const m = mocks();
    m.api.get.mockRejectedValue(new ApiError(0, "network", "Could not reach the server."));
    await layout(["BOOK"], m);
    expect(message()).toBe("Layout BOOK loaded");
  });

  it("reports a name that is neither", async () => {
    await layout(["nothere"]);
    expect(kind()).toBe("error");
    expect(message()).toBe("No layout called NOTHERE. Type LAYOUT for the list.");
  });

  it("a name that is not valid is just not found", async () => {
    const m = await layout(["not-valid"]);
    expect(m.api.get).not.toHaveBeenCalled();
    expect(message()).toBe("No layout called NOT-VALID. Type LAYOUT for the list.");
  });

  it("says so when the server is down and nothing matches", async () => {
    const m = mocks();
    m.api.get.mockRejectedValue(new ApiError(0, "network", "x"));
    await layout(["MINE"], m);
    expect(message()).toBe("Could not reach your saved layouts.");
  });

  it("refuses a saved layout that is not a valid record", async () => {
    const m = mocks();
    m.api.get.mockResolvedValue({ name: "A", version: 1, body: { nope: 1 }, updatedAt: "x" } as never);
    await layout(["A"], m);
    expect(m.controller.apply).not.toHaveBeenCalled();
    expect(kind()).toBe("error");
  });

  it("DELETE removes a layout", async () => {
    const m = await layout(["DELETE", "mine"]);
    expect(m.api.remove).toHaveBeenCalledWith("MINE");
    expect(message()).toBe("Layout MINE deleted");
  });

  it("DELETE of a preset that was never overridden is an error", async () => {
    const m = mocks();
    m.api.remove.mockResolvedValue(false);
    await layout(["DELETE", "book"], m);
    expect(kind()).toBe("error");
    expect(message()).toBe("BOOK is a preset and cannot be deleted.");
  });

  it("DELETE of a missing layout is an error", async () => {
    const m = mocks();
    m.api.remove.mockResolvedValue(false);
    await layout(["DELETE", "nothere"], m);
    expect(message()).toBe("No layout called NOTHERE. Type LAYOUT for the list.");
  });

  it("RESET closes everything", async () => {
    useWindowsStore.getState().openWindow({ content: { kind: "help", command: null } });
    const m = await layout(["RESET"]);
    expect(m.controller.reset).toHaveBeenCalled();
    expect(useWindowsStore.getState().windows).toHaveLength(0);
    expect(kind()).toBe("notice");
  });

  it("says when the dock is not ready", async () => {
    const m = mocks();
    execute(
      { kind: "shell", command: "LAYOUT", args: ["RESET"] },
      { registry, layoutApi: m.api as unknown as LayoutApi, controller: null },
    );
    await vi.waitFor(() => expect(message()).toBe("The window area is not ready yet."));
  });
});
