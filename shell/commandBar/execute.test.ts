import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureRegistry } from "@shell/commands/fixtures";
import { useThemeStore } from "@shared/theme";
import { useFeedbackStore } from "@shell/feedbackStore";
import { useWindowsStore } from "@shell/windows/windowsStore";
import { execute, LOGOUT_URL } from "./execute";

const registry = fixtureRegistry();

beforeEach(() => {
  useWindowsStore.getState().reset();
  useFeedbackStore.getState().clear();
  useThemeStore.getState().setTheme("light");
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

  it.each(["GO", "MENU", "LAYOUT"])("%s is not available yet", (command) => {
    execute({ kind: "shell", command, args: [] }, { registry });
    expect(useFeedbackStore.getState().message).toBe("Not available yet");
  });

  it("opens a menu window and a help window", () => {
    execute({ kind: "menu", command: "HEDGE", ticker: null, notices: ["Extra word X ignored"] }, { registry });
    execute({ kind: "help", command: "OPTS" }, { registry });
    expect(useWindowsStore.getState().windows.map((w) => w.content.kind)).toEqual(["menu", "help"]);
    expect(useFeedbackStore.getState().message).toBe("Extra word X ignored");
  });
});
