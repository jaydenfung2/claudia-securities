import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fixtureRegistry, lookupTicker } from "@shell/commands/fixtures";
import { RegistryContext } from "@shell/registryContext";
import { useFeedbackStore } from "@shell/feedbackStore";
import { useWindowsStore } from "@shell/windows/windowsStore";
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

function setup(history = memoryHistory()) {
  const user = userEvent.setup();
  render(
    <RegistryContext.Provider value={fixtureRegistry()}>
      <button>elsewhere</button>
      <CommandBar historyStore={history} lookupTicker={lookupTicker} navigate={vi.fn()} />
    </RegistryContext.Provider>,
  );
  const input = screen.getByLabelText("Command") as HTMLInputElement;
  return { user, input, history };
}

beforeEach(() => {
  useWindowsStore.getState().reset();
  useFeedbackStore.getState().clear();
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

  it("a bare ticker sets the active ticker", async () => {
    const { user, input } = setup();
    await user.type(input, "msft{Enter}");
    expect(useWindowsStore.getState().tickers[0]).toBe("MSFT");
    expect(await screen.findByText("Active ticker MSFT")).toBeTruthy();
  });
});
