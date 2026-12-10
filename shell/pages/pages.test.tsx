import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { buildRegistry } from "@shell/commands/registry";
import { fixture, fixtureRegistry } from "@shell/commands/fixtures";
import { RegistryContext } from "@shell/registryContext";
import { useAuthStore } from "@shell/auth/authStore";
import { FeaturePage } from "./FeaturePage";
import { HelpPage } from "./HelpPage";
import { MenuPage } from "./MenuPage";
import { SearchPage } from "./SearchPage";
import { useWindowsStore } from "@shell/windows/windowsStore";
import type { Registry } from "@shell/commands/registry";
import type { ReactNode } from "react";

const emptyRegistry = (): Registry => buildRegistry([]).registry;
const wrap = (registry: Registry, ui: ReactNode) => (
  <RegistryContext.Provider value={registry}>{ui}</RegistryContext.Provider>
);

afterEach(cleanup);

describe("HELP page", () => {
  it("shows one line for an empty registry, plus shell commands and keys", () => {
    render(wrap(emptyRegistry(), <HelpPage command={null} />));
    expect(screen.getByText("No features yet. Features are added from briefs in features/.")).toBeTruthy();
    expect(screen.getByText("LOGOUT")).toBeTruthy();
    expect(screen.getByText("Ctrl+1 to 9")).toBeTruthy();
  });

  it("lists commands grouped, with aliases", () => {
    render(wrap(fixtureRegistry(), <HelpPage command={null} />));
    expect(screen.queryByText(/No features yet/)).toBeNull();
    expect(screen.getByRole("heading", { name: "Analytics" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Operations" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Reference" })).toBeNull();
    expect(screen.getByText("HEDGE")).toBeTruthy();
    expect(screen.getByText("(HDG)")).toBeTruthy();
    expect(screen.getByText("RISK")).toBeTruthy();
  });

  it("generates HELP <CMD> from the manifest", () => {
    const registry = buildRegistry([
      { manifest: fixture({ command: "OPTS", ticker: "required", options: { exp: "string" }, examples: ["OPTS MSFT CHAIN exp=Jan27"], minRole: "trade", description: "Option chains." }) },
    ]).registry;
    render(wrap(registry, <HelpPage command="OPTS" />));
    expect(screen.getByText("Option chains.")).toBeTruthy();
    expect(screen.getByText("Needs a ticker.")).toBeTruthy();
    expect(screen.getByText("exp=")).toBeTruthy();
    expect(screen.getByText("OPTS MSFT CHAIN exp=Jan27")).toBeTruthy();
    expect(screen.getByText("Needs role trade.")).toBeTruthy();
  });

  it("explains a shell command", () => {
    render(wrap(emptyRegistry(), <HelpPage command="LOGOUT" />));
    expect(screen.getByText("Sign out")).toBeTruthy();
  });
});

describe("search page", () => {
  it("says search is not there yet and shows the text", () => {
    render(<SearchPage text="ZZZ" />);
    expect(screen.getByText("No securities yet. Search arrives with the securities table.")).toBeTruthy();
    expect(screen.getByText("Searched: ZZZ")).toBeTruthy();
  });
});

describe("menu page", () => {
  beforeEach(() => useWindowsStore.getState().reset());
  it("lists sub-pages and opens the chosen one in the same window", async () => {
    const id = useWindowsStore.getState().openWindow({ content: { kind: "menu", command: "HEDGE" } });
    render(wrap(fixtureRegistry(), <MenuPage windowId={id} command="HEDGE" />));
    screen.getByRole("button", { name: /PUTS/ }).click();
    expect(useWindowsStore.getState().windows[0]?.content).toMatchObject({ kind: "open", command: "HEDGE", subpage: "PUTS" });
  });
});

describe("feature page permissions", () => {
  const registry = buildRegistry([
    {
      manifest: fixture({
        command: "ADMN",
        minRole: "admin",
        subpages: { "": { title: "Main", page: () => Promise.resolve({ default: () => <p>secret page</p> }) } },
      }),
    },
  ]).registry;

  it("shows the role message instead of the page when the role is too low", () => {
    useAuthStore.setState({ phase: "ok", devFallback: false, user: { userId: "u", email: "e", username: "u", initials: "U", role: "trade" } });
    render(wrap(registry, <FeaturePage command="ADMN" subpage="" options={{}} ticker={null} />));
    expect(screen.getByText("Your role cannot do this. Needs admin.")).toBeTruthy();
    expect(screen.queryByText("secret page")).toBeNull();
  });

  it("lazy-loads the page when the role is enough, with grey rows meanwhile", async () => {
    useAuthStore.setState({ phase: "ok", devFallback: false, user: { userId: "u", email: "e", username: "u", initials: "U", role: "admin" } });
    render(wrap(registry, <FeaturePage command="ADMN" subpage="" options={{}} ticker={null} />));
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
    expect(await screen.findByText("secret page")).toBeTruthy();
  });
});
