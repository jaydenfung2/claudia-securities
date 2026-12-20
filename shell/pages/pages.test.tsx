import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useFeedbackStore } from "@shell/feedbackStore";
import { buildRegistry } from "@shell/commands/registry";
import { fixture, fixtureRegistry } from "@shell/commands/fixtures";
import { RegistryContext } from "@shell/registryContext";
import { useAuthStore } from "@shell/auth/authStore";
import { useBookmarksStore } from "@shell/commandBar/bookmarksStore";
import { FeaturePage } from "./FeaturePage";
import { GoPage } from "./GoPage";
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

  it("separates Research and Analytics tabs and sections, and keeps Operations free of Portfolio overlap", async () => {
    const user = userEvent.setup();
    const registry = buildRegistry([
      { manifest: fixture({ command: "PORT", group: "reference", menuCategory: "Portfolio", menuOrder: 1 }) },
      { manifest: fixture({ command: "CASH", group: "operations", menuCategory: "Portfolio" }) },
      { manifest: fixture({ command: "SEC", group: "reference", menuCategory: "Research" }) },
      { manifest: fixture({ command: "THESIS", group: "analytics", menuCategory: "Research" }) },
      { manifest: fixture({ command: "HEDGE", group: "analytics", menuCategory: "Analytics" }) },
      { manifest: fixture({ command: "TRADE", group: "operations", menuCategory: "Operations", menuOrder: 1 }) },
      { manifest: fixture({ command: "AUDIT", group: "operations", menuCategory: "Operations" }) },
    ]).registry;
    render(wrap(registry, <HelpPage command={null} />));

    const tabs = screen.getAllByRole("tab").map((t) => t.textContent?.trim().replace(/\s+\d+$/, ""));
    expect(tabs).toEqual(["All", "Portfolio", "Research", "Analytics", "Operations", "Shell", "Keys"]);

    const opsSection = screen.getByTestId("help-group-operations");
    expect(opsSection.textContent).toContain("TRADE");
    expect(opsSection.textContent).toContain("AUDIT");
    expect(opsSection.textContent).not.toContain("PORT");
    expect(opsSection.textContent).not.toContain("CASH");

    const researchSection = screen.getByTestId("help-group-research");
    expect(researchSection.textContent).toContain("SEC");
    expect(researchSection.textContent).toContain("THESIS");
    expect(researchSection.textContent).not.toContain("HEDGE");

    await user.click(screen.getByRole("tab", { name: /Research/ }));
    expect(screen.getByTestId("help-group-research")).toBeTruthy();
    expect(screen.queryByTestId("help-group-analytics")).toBeNull();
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

  it("filters commands by keyword and alias", async () => {
    const user = userEvent.setup();
    render(wrap(fixtureRegistry(), <HelpPage command={null} />));
    const input = screen.getByRole("searchbox", { name: "Filter commands" });
    await user.type(input, "HDG");
    expect(screen.getByRole("button", { name: "HEDGE" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "RISK" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Shell commands" })).toBeNull();
  });

  it("narrows visible sections with category tabs", async () => {
    const user = userEvent.setup();
    render(wrap(fixtureRegistry(), <HelpPage command={null} />));
    await user.click(screen.getByRole("tab", { name: /Operations/ }));
    expect(screen.getByRole("heading", { name: "Operations" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Analytics" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Shell commands" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Keys" })).toBeNull();
  });

  it("opens a command and sub-page when clicked", async () => {
    useWindowsStore.getState().reset();
    const user = userEvent.setup();
    render(wrap(fixtureRegistry(), <HelpPage command={null} />));
    await user.click(screen.getByRole("button", { name: "HEDGE" }));
    expect(useWindowsStore.getState().windows[0]?.content).toMatchObject({ kind: "open", command: "HEDGE", subpage: "" });
    await user.click(screen.getByRole("button", { name: "PUTS" }));
    expect(useWindowsStore.getState().windows[1]?.content).toMatchObject({ kind: "open", command: "HEDGE", subpage: "PUTS" });
  });

  it("navigates to Docs, runs an example, and returns to All commands", async () => {
    useWindowsStore.getState().reset();
    const user = userEvent.setup();
    const registry = buildRegistry([
      {
        manifest: fixture({
          command: "HEDGE",
          ticker: "optional",
          examples: ["HEDGE PUTS"],
          subpages: {
            "": { title: "Payoff", page: () => Promise.resolve({ default: () => null }) },
            PUTS: { title: "Puts", page: () => Promise.resolve({ default: () => null }) },
          },
        }),
      },
    ]).registry;
    const winId = useWindowsStore.getState().openWindow({ content: { kind: "help", command: null } });
    const { rerender } = render(wrap(registry, <HelpPage command={null} windowId={winId} />));
    await user.click(screen.getByRole("button", { name: "Help for HEDGE" }));
    expect(useWindowsStore.getState().windows[0]?.content).toMatchObject({ kind: "help", command: "HEDGE" });

    rerender(wrap(registry, <HelpPage command="HEDGE" windowId={winId} />));
    await user.click(screen.getByRole("button", { name: "HEDGE PUTS" }));
    await vi.waitFor(() => {
      expect(useWindowsStore.getState().windows.some((w) => w.content.kind === "open" && w.content.command === "HEDGE" && w.content.subpage === "PUTS")).toBe(true);
    });

    await user.click(screen.getByRole("button", { name: "← All commands" }));
    expect(useWindowsStore.getState().windows[0]?.content).toMatchObject({ kind: "help", command: null });
  });
});

describe("search page", () => {
  const hit = (symbol: string, exchange: string, name: string, currency = "USD") => ({
    securityId: `s_${symbol}_${exchange}`, symbol, exchange, name, assetClass: "equity", currency,
  });
  const respond = (body: unknown, status = 200) =>
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })));

  beforeEach(() => {
    useWindowsStore.getState().reset();
    useFeedbackStore.getState().clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows grey rows while loading, then a dense table of results", async () => {
    const fetchMock = respond([hit("MSFT", "XNAS", "Microsoft Corporation"), hit("VOD", "XLON", "Vodafone Group Plc", "GBP")]);
    vi.stubGlobal("fetch", fetchMock);
    render(<SearchPage text="MS" />);
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
    expect(await screen.findByText("Microsoft Corporation")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("/api/securities/search?q=MS&limit=25", expect.anything());
    const rows = screen.getAllByRole("row");
    expect(rows).toHaveLength(3); // header + 2
    expect(rows[1]?.textContent).toBe("MSFTXNASMicrosoft CorporationUSD");
    expect(rows[2]?.textContent).toBe("VODXLONVodafone Group PlcGBP");
    expect(screen.getByText("Searched: MS")).toBeTruthy();
  });

  it("says when nothing matches", async () => {
    vi.stubGlobal("fetch", respond([]));
    render(<SearchPage text="ZZZ" />);
    expect(await screen.findByText('No securities match "ZZZ". Try a symbol, part of a name or an ISIN.')).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows an error with Retry, and retry searches again", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "internal", message: "Something went wrong." } }), { status: 500 }))
      .mockResolvedValue(new Response(JSON.stringify([hit("MSFT", "XNAS", "Microsoft Corporation")]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<SearchPage text="MS" />);
    expect(await screen.findByText("Search failed.")).toBeTruthy();
    expect(screen.getByRole("alert").getAttribute("title")).toBe("Something went wrong.");
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Microsoft Corporation")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not call the server for empty text", () => {
    const fetchMock = respond([]);
    vi.stubGlobal("fetch", fetchMock);
    render(<SearchPage text="  " />);
    expect(screen.getByText("Type a symbol, name or ISIN, e.g. MSFT.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("clicking a row, or pressing Enter on it, sets the active ticker", async () => {
    vi.stubGlobal("fetch", respond([hit("MSFT", "XNAS", "Microsoft Corporation"), hit("VOD", "XLON", "Vodafone Group Plc", "GBP")]));
    const user = userEvent.setup();
    render(<SearchPage text="M" />);
    await user.click(await screen.findByText("Microsoft Corporation"));
    expect(useWindowsStore.getState().tickers[0]).toBe("MSFT");
    expect(useFeedbackStore.getState().message).toBe("Active ticker MSFT");

    const vodRow = screen.getByText("Vodafone Group Plc").closest("tr") as HTMLElement;
    vodRow.focus();
    await user.keyboard("{Enter}");
    expect(useWindowsStore.getState().tickers[0]).toBe("VOD");
  });

  it("arrow keys move between rows", async () => {
    vi.stubGlobal("fetch", respond([hit("MSFT", "XNAS", "Microsoft Corporation"), hit("VOD", "XLON", "Vodafone Group Plc", "GBP")]));
    const user = userEvent.setup();
    render(<SearchPage text="M" />);
    const first = (await screen.findByText("Microsoft Corporation")).closest("tr") as HTMLElement;
    first.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toContain("VOD");
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(first);
  });
});

describe("menu page", () => {
  beforeEach(() => {
    useWindowsStore.getState().reset();
    useAuthStore.setState({
      phase: "ok",
      devFallback: false,
      user: { userId: "u", email: "e", username: "u", initials: "U", role: "view" },
    });
  });

  it("lists sub-pages and opens the chosen one in the same window", async () => {
    const id = useWindowsStore.getState().openWindow({ content: { kind: "menu", command: "HEDGE" } });
    render(wrap(fixtureRegistry(), <MenuPage windowId={id} command="HEDGE" />));
    screen.getByRole("button", { name: /PUTS/ }).click();
    expect(useWindowsStore.getState().windows[0]?.content).toMatchObject({ kind: "open", command: "HEDGE", subpage: "PUTS" });
  });

  it("auto-discovers a brand-new synthetic feature manifest with zero edits to MenuPage", () => {
    const synthetic = fixture({
      command: "ZYXW",
      aliases: ["ZYX"],
      title: "Quantum Yield",
      description: "Brand new synthetic feature.",
      group: "analytics",
      menuCategory: "Exotics Lab",
      keywords: ["quantum", "unicorn"],
      minRole: "pm",
      subpages: {
        "": { title: "Overview", page: () => Promise.resolve({ default: () => null }) },
        CALC: { title: "Calculator", page: () => Promise.resolve({ default: () => null }) },
      },
    });
    const registry = buildRegistry([
      { manifest: fixture({ command: "HEDGE", aliases: ["HDG"], title: "Hedge" }) },
      { manifest: synthetic },
    ]).registry;
    const id = useWindowsStore.getState().openWindow({ content: { kind: "menu", command: null } });
    render(wrap(registry, <MenuPage windowId={id} command={null} />));

    expect(screen.getByRole("heading", { name: "Exotics Lab" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "ZYXW" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "CALC" })).toBeTruthy();
    expect(screen.getByText("pm")).toBeTruthy();
    const row = screen.getByRole("button", { name: "ZYXW" }).closest("[data-restricted]");
    expect(row?.getAttribute("data-restricted")).toBe("true");
  });

  it("filters by keywords/aliases/group and supports keyboard navigation", async () => {
    const user = userEvent.setup();
    const registry = buildRegistry([
      { manifest: fixture({ command: "FXAA", title: "FX Desk", menuCategory: "Macro & FX", keywords: ["carry"] }) },
      { manifest: fixture({ command: "PORT", title: "Portfolio", menuCategory: "Core Book" }) },
    ]).registry;
    const id = useWindowsStore.getState().openWindow({ content: { kind: "menu", command: null } });
    const { rerender } = render(wrap(registry, <MenuPage windowId={id} command={null} group="Macro & FX" />));
    expect(screen.getByRole("button", { name: "FXAA" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "PORT" })).toBeNull();

    rerender(wrap(registry, <MenuPage windowId={id} command={null} />));
    await user.click(screen.getByRole("tab", { name: /All/ }));
    const search = screen.getByRole("searchbox", { name: "Filter menu" });
    await user.type(search, "carry");
    expect(screen.getByRole("button", { name: "FXAA" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "PORT" })).toBeNull();

    await user.keyboard("{Enter}");
    expect(useWindowsStore.getState().windows.some((w) => w.content.kind === "open" && w.content.command === "FXAA")).toBe(true);
  });

  it("matches HELP category ordering and appends custom categories alphabetically", () => {
    const registry = buildRegistry([
      { manifest: fixture({ command: "TRADE", group: "operations", menuCategory: "Operations", menuOrder: 1 }) },
      { manifest: fixture({ command: "HEDGE", group: "analytics", menuCategory: "Analytics" }) },
      { manifest: fixture({ command: "SEC", group: "reference", menuCategory: "Research" }) },
      { manifest: fixture({ command: "PORT", group: "reference", menuCategory: "Portfolio", menuOrder: 1 }) },
      { manifest: fixture({ command: "ZETA", group: "analytics", menuCategory: "Zeta Lab" }) },
      { manifest: fixture({ command: "ALFA", group: "analytics", menuCategory: "Alpha Lab" }) },
    ]).registry;
    const id = useWindowsStore.getState().openWindow({ content: { kind: "menu", command: null } });
    const { unmount } = render(wrap(registry, <MenuPage windowId={id} command={null} />));
    const menuHeadings = screen
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(menuHeadings).toEqual(["Portfolio", "Research", "Analytics", "Operations", "Alpha Lab", "Zeta Lab"]);
    unmount();

    render(wrap(registry, <HelpPage command={null} />));
    const helpHeadings = screen
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent)
      .filter((t) => t !== "Shell commands" && t !== "Keys");
    expect(helpHeadings).toEqual(menuHeadings);
  });

  it("filters MENU <GROUP> by both display category and legacy folder group", () => {
    const registry = buildRegistry([
      { manifest: fixture({ command: "SEC", group: "reference", menuCategory: "Research" }) },
      { manifest: fixture({ command: "PORT", group: "reference", menuCategory: "Portfolio" }) },
      { manifest: fixture({ command: "CASH", group: "operations", menuCategory: "Portfolio" }) },
      { manifest: fixture({ command: "TRADE", group: "operations", menuCategory: "Operations" }) },
    ]).registry;
    const id = useWindowsStore.getState().openWindow({ content: { kind: "menu", command: null } });
    const { rerender } = render(wrap(registry, <MenuPage windowId={id} command={null} group="RESEARCH" />));
    expect(screen.getByRole("button", { name: "SEC" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "PORT" })).toBeNull();

    rerender(wrap(registry, <MenuPage windowId={id} command={null} group="reference" />));
    expect(screen.getByRole("button", { name: "SEC" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "PORT" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "TRADE" })).toBeNull();
  });

  it("shows only the selected display category when tabs are clicked", async () => {
    const user = userEvent.setup();
    const registry = buildRegistry([
      { manifest: fixture({ command: "PNL", group: "analytics", menuCategory: "Portfolio" }) },
      { manifest: fixture({ command: "FX", group: "analytics", menuCategory: "Research" }) },
      { manifest: fixture({ command: "RISK", group: "analytics", menuCategory: "Analytics" }) },
      { manifest: fixture({ command: "CASH", group: "operations", menuCategory: "Portfolio" }) },
      { manifest: fixture({ command: "TRADE", group: "operations", menuCategory: "Operations" }) },
    ]).registry;
    const id = useWindowsStore.getState().openWindow({ content: { kind: "menu", command: null } });
    render(wrap(registry, <MenuPage windowId={id} command={null} />));

    await user.click(screen.getByRole("tab", { name: /^Analytics/ }));
    expect(screen.getByTestId("menu-group-analytics")).toBeTruthy();
    expect(screen.getByRole("button", { name: "RISK" })).toBeTruthy();
    expect(screen.queryByTestId("menu-group-portfolio")).toBeNull();
    expect(screen.queryByTestId("menu-group-research")).toBeNull();
    expect(screen.queryByRole("button", { name: "PNL" })).toBeNull();
    expect(screen.queryByRole("button", { name: "FX" })).toBeNull();

    await user.click(screen.getByRole("tab", { name: /^Operations/ }));
    expect(screen.getByTestId("menu-group-operations")).toBeTruthy();
    expect(screen.getByRole("button", { name: "TRADE" })).toBeTruthy();
    expect(screen.queryByTestId("menu-group-portfolio")).toBeNull();
    expect(screen.queryByRole("button", { name: "CASH" })).toBeNull();
  });
});

describe("go page", () => {
  beforeEach(() => {
    useWindowsStore.getState().reset();
    useFeedbackStore.getState().clear();
    useBookmarksStore.setState({
      bookmarks: [
        { name: "DESK", commandText: "HEDGE PUTS", label: "My desk", updatedAt: "2026-01-01T10:00:00.000Z" },
      ],
      loaded: true,
      loading: false,
      error: null,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              bookmarks: [
                { name: "DESK", commandText: "HEDGE PUTS", label: "My desk", updatedAt: "2026-01-01T10:00:00.000Z" },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        ),
      ),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("renders bookmarks, recent commands, and layout presets and launches a bookmark", async () => {
    const user = userEvent.setup();
    const historyStore = { load: () => ["RISK", "HEDGE PUTS"], save: () => undefined };
    render(wrap(fixtureRegistry(), <GoPage historyStore={historyStore} />));
    expect(screen.getByRole("button", { name: "DESK" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "RISK" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /BOOK/ })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "DESK" }));
    await vi.waitFor(() => {
      expect(
        useWindowsStore.getState().windows.some((w) => w.content.kind === "open" && w.content.command === "HEDGE" && w.content.subpage === "PUTS"),
      ).toBe(true);
    });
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

describe("HELP keys", () => {
  afterEach(() => {
    delete window.__CLAUDIA_APP__;
  });
  const setPlatform = (platform: "macos" | "windows") => {
    window.__CLAUDIA_APP__ = { version: "1.0.0", platform };
  };

  it("names Option and Control on a Mac", () => {
    setPlatform("macos");
    render(wrap(emptyRegistry(), <HelpPage command={null} />));
    expect(screen.getByText("Option (⌥)+Enter")).toBeTruthy();
    expect(screen.getByText("Option (⌥)+Shift+Arrow")).toBeTruthy();
    expect(screen.getByText("Option (⌥)+M")).toBeTruthy();
    expect(screen.getByText("Control (⌃)+1 to 9")).toBeTruthy();
    expect(screen.queryByText("Alt+M")).toBeNull();
    expect(screen.getByText(/On a Mac, use Control, not Command, for the Ctrl keys\./)).toBeTruthy();
  });

  it("names Alt and Ctrl on Windows", () => {
    setPlatform("windows");
    render(wrap(emptyRegistry(), <HelpPage command={null} />));
    expect(screen.getByText("Alt+Enter")).toBeTruthy();
    expect(screen.getByText("Alt+M")).toBeTruthy();
    expect(screen.getByText("Alt+[ and Alt+]")).toBeTruthy();
    expect(screen.getByText("Ctrl+1 to 9")).toBeTruthy();
    expect(screen.queryByText(/Option \(/)).toBeNull();
  });

  it("lists the mouse actions", () => {
    render(wrap(emptyRegistry(), <HelpPage command={null} />));
    expect(screen.getByText("Drag a title bar")).toBeTruthy();
    expect(screen.getByText("Double-click a title bar")).toBeTruthy();
    expect(screen.getByText("Drag a divider")).toBeTruthy();
  });

  it("HELP KEYS shows only the Keys section", () => {
    render(wrap(fixtureRegistry(), <HelpPage command="KEYS" />));
    expect(screen.getByRole("heading", { name: "Keys" })).toBeTruthy();
    expect(screen.getByTestId("help-keys")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Commands" })).toBeNull();
    expect(screen.queryByText("HEDGE")).toBeNull();
  });
});
