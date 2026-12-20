import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fixtureRegistry, lookupTicker } from "@shell/commands/fixtures";
import { RegistryContext } from "@shell/registryContext";
import { useFeedbackStore } from "@shell/feedbackStore";
import { takePlacement, useWindowsStore } from "@shell/windows/windowsStore";
import { useBookmarksStore } from "./bookmarksStore";
import { CommandBar } from "./CommandBar";
import type { HistoryStore } from "./historyStore";

function memoryHistory(initial: string[] = []): HistoryStore & { saved: string[] } {
  const h = {
    saved: initial,
    load: () => [...h.saved],
    save: (list: string[]) => {
      h.saved = list;
    },
  };
  return h;
}

const noTickers = () => Promise.resolve([]);

function setup(history = memoryHistory(), suggestTickers: ComponentProps<typeof CommandBar>["suggestTickers"] = noTickers) {
  const user = userEvent.setup();
  render(
    <RegistryContext.Provider value={fixtureRegistry()}>
      <button>elsewhere</button>
      <CommandBar historyStore={history} lookupTicker={lookupTicker} suggestTickers={suggestTickers} navigate={vi.fn()} />
    </RegistryContext.Provider>,
  );
  const input = screen.getByLabelText("Command") as HTMLInputElement;
  return { user, input, history };
}

beforeEach(() => {
  useWindowsStore.getState().reset();
  useFeedbackStore.getState().clear();
  useBookmarksStore.getState().reset();
});
afterEach(cleanup);

describe("CommandBar", () => {
  it("focuses and fills the bar when a letter is typed outside an input", async () => {
    const { user, input } = setup();
    screen.getByText("elsewhere").focus();
    await user.keyboard("h");
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("h");
  });

  it("does not steal letters typed in another input", async () => {
    const { user, input } = setup();
    const other = document.createElement("input");
    document.body.appendChild(other);
    other.focus();
    await user.keyboard("x");
    expect(other.value).toBe("x");
    expect(input.value).toBe("");
    other.remove();
  });

  it("runs the command on Enter, clears the bar and records history", async () => {
    const { user, input, history } = setup();
    await user.type(input, "opts msft chain{Enter}");
    expect(input.value).toBe("");
    const { windows } = useWindowsStore.getState();
    expect(windows).toHaveLength(1);
    expect(windows[0]?.content).toMatchObject({ kind: "open", command: "OPTS", subpage: "CHAIN" });
    expect(windows[0]?.ticker).toBe("MSFT");
    expect(history.saved).toEqual(["opts msft chain"]);
  });

  it("shows one-line errors in the feedback area", async () => {
    const { user, input } = setup();
    await user.type(input, "risk msft{Enter}");
    expect(await screen.findByText("RISK takes no ticker.")).toBeTruthy();
    expect(useWindowsStore.getState().windows).toHaveLength(0);
  });

  it("completes the top suggestion with Tab", async () => {
    const { user, input } = setup();
    await user.type(input, "he");
    expect(screen.getAllByRole("option")[0]?.textContent).toContain("HELP");
    await user.keyboard("{Tab}");
    expect(input.value).toBe("HELP ");
    await user.keyboard("he{Tab}");
    expect(input.value).toBe("HELP HEDGE ");
  });

  it("suggests sub-pages once a command is typed", async () => {
    const { user, input } = setup();
    await user.type(input, "hedge ");
    expect(screen.getByRole("option", { name: /PUTS/ })).toBeTruthy();
    await user.keyboard("p{Tab}");
    expect(input.value).toBe("hedge PUTS ");
  });

  it("walks history with Up and Down when the bar is empty", async () => {
    const { user, input } = setup(memoryHistory(["first", "second"]));
    await user.click(input);
    await user.keyboard("{ArrowUp}");
    expect(input.value).toBe("second");
    await user.keyboard("{ArrowUp}");
    expect(input.value).toBe("first");
    await user.keyboard("{ArrowUp}");
    expect(input.value).toBe("first");
    await user.keyboard("{ArrowDown}");
    expect(input.value).toBe("second");
    await user.keyboard("{ArrowDown}");
    expect(input.value).toBe("");
  });

  it("does not use history when the bar already has typed text", async () => {
    const { user, input } = setup(memoryHistory(["old"]));
    await user.type(input, "abc{ArrowUp}");
    expect(input.value).toBe("abc");
  });

  it("keeps only the last 200 commands", async () => {
    const seed = Array.from({ length: 200 }, (_, i) => `c${i}`);
    const { user, input, history } = setup(memoryHistory(seed));
    await user.type(input, "zzz{Enter}");
    expect(history.saved).toHaveLength(200);
    expect(history.saved[0]).toBe("c1");
    expect(history.saved.at(-1)).toBe("zzz");
  });

  it("Esc clears the bar when it has text, otherwise closes the focused window", async () => {
    const { user, input } = setup();
    useWindowsStore.getState().openWindow({ content: { kind: "help", command: null } });
    await user.type(input, "abc");
    await user.keyboard("{Escape}");
    expect(input.value).toBe("");
    expect(useWindowsStore.getState().windows).toHaveLength(1);
    await user.keyboard("{Escape}");
    expect(useWindowsStore.getState().windows).toHaveLength(0);
  });

  it("a bare unknown word opens search results", async () => {
    const { user, input } = setup();
    await user.type(input, "zzzz{Enter}");
    expect(useWindowsStore.getState().windows[0]?.content).toEqual({ kind: "search", text: "ZZZZ" });
  });

  it("Enter splits, Shift+Enter replaces the focused window and Alt+Enter opens a tab", async () => {
    const { user, input } = setup();
    await user.type(input, "opts msft{Enter}");
    const first = useWindowsStore.getState().windows[0]?.id ?? "";
    expect(takePlacement(first)).toMatchObject({ mode: "split" });

    await user.type(input, "zzzz{Shift>}{Enter}{/Shift}");
    let { windows } = useWindowsStore.getState();
    expect(windows).toHaveLength(1);
    expect(windows[0]?.id).toBe(first);
    expect(windows[0]?.content).toEqual({ kind: "search", text: "ZZZZ" });

    await user.type(input, "help{Alt>}{Enter}{/Alt}");
    windows = useWindowsStore.getState().windows;
    expect(windows).toHaveLength(2);
    expect(windows[1]?.content.kind).toBe("help");
    expect(takePlacement(windows[1]?.id ?? "")).toEqual({ mode: "tab", referenceId: first });
    expect(input.value).toBe("");
  });

  it("a bare ticker sets the active ticker", async () => {
    const { user, input } = setup();
    await user.type(input, "msft{Enter}");
    expect(useWindowsStore.getState().tickers[0]).toBe("MSFT");
    expect(await screen.findByText("Active ticker MSFT")).toBeTruthy();
  });
  it("shows ticker suggestions from search after commands, and a sub-page after the ticker (doc 02 order)", async () => {
    const suggestTickers = vi.fn(() => Promise.resolve([{ symbol: "MSFT", name: "Microsoft Corporation", exchange: "XNAS" }]));
    const { user, input } = setup(memoryHistory(), suggestTickers);
    await user.type(input, "ms");
    const options = await screen.findAllByRole("option");
    expect(suggestTickers).toHaveBeenCalledWith("ms");
    expect(options.map((o) => o.querySelector(".cmdbar__suggestion-label")?.textContent)).toEqual(["MSFT"]);
    expect(screen.getByText("Microsoft Corporation (XNAS)")).toBeTruthy();

    // After "opts " the typed word is a ticker slot; tickers come before sub-pages.
    await user.clear(input);
    await user.type(input, "opts c");
    await screen.findByText("Microsoft Corporation (XNAS)");
    const labels = screen.getAllByRole("option").map((o) => o.querySelector(".cmdbar__suggestion-label")?.textContent);
    expect(labels).toEqual(["MSFT", "CHAIN"]);
  });

  it("puts commands first but still leaves room for tickers", async () => {
    const tickers = ["HAL", "HD", "HON"].map((symbol) => ({ symbol, name: `${symbol} Inc` }));
    const { user, input } = setup(memoryHistory(), () => Promise.resolve(tickers));
    await user.type(input, "h");
    await screen.findByText("HAL Inc");
    const labels = screen.getAllByRole("option").map((o) => o.querySelector(".cmdbar__suggestion-label")?.textContent);
    expect(labels.slice(0, 2)).toEqual(["HDG", "HELP"]);
    expect(labels.slice(-3)).toEqual(["HAL", "HD", "HON"]);
  });

  it("debounces ticker search to one call per pause", async () => {
    const suggestTickers = vi.fn(() => Promise.resolve([]));
    const { user, input } = setup(memoryHistory(), suggestTickers);
    await user.type(input, "msf");
    await new Promise((r) => setTimeout(r, 350));
    expect(suggestTickers).toHaveBeenCalledTimes(1);
    expect(suggestTickers).toHaveBeenCalledWith("msf");
  });

  it("supports arrow-key suggestion selection and accepting with Enter or Tab", async () => {
    const { user, input } = setup();
    await user.type(input, "h");
    const opts = screen.getAllByRole("option");
    expect(opts.length).toBeGreaterThanOrEqual(2);
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(opts[1]?.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{Enter}");
    expect(input.value).toBe("HELP ");
  });

  it("focuses the bar with Ctrl+K and '/' outside inputs", async () => {
    const { user, input } = setup();
    screen.getByText("elsewhere").focus();
    await user.keyboard("/");
    expect(document.activeElement).toBe(input);

    screen.getByText("elsewhere").focus();
    await user.keyboard("{Control>}k{/Control}");
    expect(document.activeElement).toBe(input);
  });

  it("searches command history fuzzily with Ctrl+R and runs the match", async () => {
    const { user, input } = setup(memoryHistory(["risk", "opts msft chain", "hedge puts"]));
    await user.click(input);
    await user.keyboard("{Control>}r{/Control}omc{Enter}");
    await vi.waitFor(() => {
      expect(useWindowsStore.getState().windows[0]?.content).toMatchObject({ kind: "open", command: "OPTS", subpage: "CHAIN" });
    });
  });

  it("guards Escape when a modal dialog is open", async () => {
    const { user, input } = setup();
    useWindowsStore.getState().openWindow({ content: { kind: "help", command: null } });
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);
    await user.click(input);
    await user.keyboard("{Escape}");
    expect(useWindowsStore.getState().windows).toHaveLength(1);
    dialog.remove();
    await user.keyboard("{Escape}");
    expect(useWindowsStore.getState().windows).toHaveLength(0);
  });

  it("expands personal bookmarks directly as aliases", async () => {
    useBookmarksStore.setState({
      bookmarks: [{ name: "MYH", commandText: "HEDGE PUTS", label: null, updatedAt: "2026-01-01T00:00:00.000Z" }],
      loaded: true,
    });
    const { user, input } = setup();
    await user.type(input, "myh{Enter}");
    await vi.waitFor(() => {
      expect(useWindowsStore.getState().windows[0]?.content).toMatchObject({ kind: "open", command: "HEDGE", subpage: "PUTS" });
    });
  });
});
