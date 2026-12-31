import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ParseResult } from "@shell/commands/parse";
import { fixtureRegistry } from "@shell/commands/fixtures";
import { useThemeStore } from "@shared/theme";
import { useFeedbackStore } from "@shell/feedbackStore";
import { takePlacement, useWindowsStore } from "@shell/windows/windowsStore";
import { useBookmarksStore } from "./bookmarksStore";
import { execute, LOGOUT_URL } from "./execute";

const registry = fixtureRegistry();

beforeEach(() => {
  useWindowsStore.getState().reset();
  useFeedbackStore.getState().clear();
  useThemeStore.getState().setTheme("light");
  useBookmarksStore.getState().reset();
});

describe("execute shell commands", () => {
  it("LOGOUT navigates to the Access logout URL", () => {
    const navigate = vi.fn();
    execute({ kind: "shell", command: "LOGOUT", args: [] }, { registry, navigate });
    expect(navigate).toHaveBeenCalledWith(LOGOUT_URL);
    expect(LOGOUT_URL).toBe("/cdn-cgi/access/logout");
  });

  it("SET THEME switches the theme", () => {
    execute({ kind: "shell", command: "SET", args: ["THEME", "DARK"] }, { registry });
    expect(useThemeStore.getState().name).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("SET THEME with a bad name shows one line", () => {
    execute({ kind: "shell", command: "SET", args: ["THEME", "PINK"] }, { registry });
    expect(useFeedbackStore.getState().message).toBe("SET THEME takes light or dark.");
    expect(useThemeStore.getState().name).toBe("light");
  });

  it("SET TICKER NONE clears the active ticker", () => {
    useWindowsStore.getState().setActiveTicker("NVDA");
    expect(useWindowsStore.getState().tickers[0]).toBe("NVDA");
    execute({ kind: "shell", command: "SET", args: ["TICKER", "NONE"] }, { registry });
    expect(useWindowsStore.getState().tickers[0]).toBeNull();
    expect(useFeedbackStore.getState().message).toBe("Active ticker cleared");
  });

  it("CLEAR, CLR, and CLEAR TICKER clear the active ticker", () => {
    for (const [cmd, args] of [
      ["CLEAR", []],
      ["CLR", []],
      ["CLEAR", ["TICKER"]],
    ] as const) {
      useWindowsStore.getState().setActiveTicker("MSFT");
      execute({ kind: "shell", command: cmd, args: [...args] }, { registry });
      expect(useWindowsStore.getState().tickers[0]).toBeNull();
      expect(useFeedbackStore.getState().message).toBe("Active ticker cleared");
    }
    execute({ kind: "shell", command: "CLEAR", args: ["EXTRA"] }, { registry });
    expect(useFeedbackStore.getState().message).toBe("CLEAR takes no arguments (clears the active ticker).");
  });

  it("REFRESH bumps refreshEpoch and reports status", async () => {
    useWindowsStore.getState().openWindow({ content: { kind: "help", command: null } });
    const before = useWindowsStore.getState().refreshEpoch;
    execute({ kind: "shell", command: "REFRESH", args: [] }, { registry });
    await vi.waitFor(() => {
      expect(useWindowsStore.getState().refreshEpoch).toBe(before + 1);
    });
    expect(useFeedbackStore.getState().message).toBe("Refreshed 1 open page");
  });

  it("opens MENU all, MENU <COMMAND>, MENU <GROUP>, and GO", () => {
    execute({ kind: "shell", command: "MENU", args: [] }, { registry });
    execute({ kind: "shell", command: "MENU", args: ["HEDGE"] }, { registry });
    execute({ kind: "shell", command: "MENU", args: ["ANALYTICS"] }, { registry });
    execute({ kind: "shell", command: "GO", args: [] }, { registry });
    expect(useWindowsStore.getState().windows.map((w) => w.content)).toEqual([
      { kind: "menu", command: null },
      { kind: "menu", command: "HEDGE" },
      { kind: "menu", command: null, group: "ANALYTICS" },
      { kind: "go" },
    ]);
  });

  it("GO <name> launches a saved bookmark and reports missing bookmarks", async () => {
    useBookmarksStore.setState({
      bookmarks: [{ name: "DESK", commandText: "HEDGE PUTS", label: null, updatedAt: "2026-01-01T00:00:00.000Z" }],
      loaded: true,
    });
    execute({ kind: "shell", command: "GO", args: ["DESK"] }, { registry });
    await vi.waitFor(() => {
      expect(useWindowsStore.getState().windows[0]?.content).toMatchObject({ kind: "open", command: "HEDGE", subpage: "PUTS" });
    });
    execute({ kind: "shell", command: "GO", args: ["NOPE"] }, { registry });
    expect(useFeedbackStore.getState().message).toBe("No bookmark called NOPE. Type GO for the list.");
  });

  it("opens a menu window and a help window", () => {
    execute({ kind: "menu", command: "HEDGE", ticker: null, notices: ["Extra word X ignored"] }, { registry });
    execute({ kind: "help", command: "OPTS" }, { registry });
    expect(useWindowsStore.getState().windows.map((w) => w.content.kind)).toEqual(["menu", "help"]);
    expect(useFeedbackStore.getState().message).toBe("Extra word X ignored");
  });

  describe("open modes", () => {
    const first = () =>
      useWindowsStore.getState().openWindow({ content: { kind: "open", command: "OPTS", subpage: "", options: {} }, takesTicker: true });

    it("defaults to a tab: a new window joins the focused group", () => {
      first();
      execute({ kind: "help", command: null }, { registry });
      const s = useWindowsStore.getState();
      expect(s.windows).toHaveLength(2);
      expect(takePlacement(s.windows[1]?.id ?? "")).toMatchObject({ mode: "tab" });
    });

    it("split adds a window with the split hint", () => {
      first();
      execute({ kind: "search", text: "ZZ" }, { registry, mode: "split" });
      const s = useWindowsStore.getState();
      expect(s.windows).toHaveLength(2);
      expect(takePlacement(s.windows[1]?.id ?? "")).toMatchObject({ mode: "split" });
    });

    const results: [string, ParseResult][] = [
      ["help", { kind: "help", command: "OPTS" }],
      ["search", { kind: "search", text: "ZZ" }],
      ["menu", { kind: "menu", command: "HEDGE", ticker: null, notices: [] }],
    ];
    it.each(results)("replace swaps the focused window's content for %s", (kind, result) => {
      const id = first();
      execute(result, { registry, mode: "replace" });
      const { windows, focusedId } = useWindowsStore.getState();
      expect(windows).toHaveLength(1);
      expect(windows[0]?.id).toBe(id);
      expect(windows[0]?.content.kind).toBe(kind);
      expect(focusedId).toBe(id);
    });

    it("replace for an open result keeps the id and applies the ticker", () => {
      const id = first();
      execute(
        { kind: "open", command: "OPTS", ticker: "MSFT", subpage: "CHAIN", options: {}, notices: [] },
        { registry, mode: "replace" },
      );
      const w = useWindowsStore.getState().windows;
      expect(w).toHaveLength(1);
      expect(w[0]).toMatchObject({ id, ticker: "MSFT", content: { subpage: "CHAIN" } });
    });

    it("replace with no window opens one", () => {
      execute({ kind: "help", command: null }, { registry, mode: "replace" });
      expect(useWindowsStore.getState().windows).toHaveLength(1);
    });
  });
});
