import { useMemo, useState, type MouseEvent } from "react";
import { DISPLAY_CATEGORIES, displayCategoryOf, type FeatureManifest } from "@shared/feature/defineFeature";
import { useThemeStore } from "@shared/theme";
import { EmptyState } from "@shared/ui";
import { execute } from "@shell/commandBar/execute";
import { SHELL_COMMAND_HELP } from "@shell/commands/shellRegistry";
import { lookupTicker } from "@shell/commandBar/tickerLookup";
import { parseCommand } from "@shell/commands/parse";
import { HELP_KEYS_TOPIC, isReserved, RESERVED_WORDS, type ReservedWord } from "@shell/commands/reserved";
import { detectPlatform, keyNames, type KeyNames } from "@shell/platform";
import { useRegistry } from "@shell/registryContext";
import { selectActiveTicker, useWindowsStore, type OpenMode } from "@shell/windows/windowsStore";
import "./pages.css";

const CATEGORY_ORDER: readonly string[] = DISPLAY_CATEGORIES;

function compareCategories(a: string, b: string): number {
  const ai = CATEGORY_ORDER.indexOf(a);
  const bi = CATEGORY_ORDER.indexOf(b);
  if (ai !== -1 && bi !== -1) return ai - bi;
  if (ai !== -1) return -1;
  if (bi !== -1) return 1;
  return a.localeCompare(b);
}

function categorySlug(cat: string): string {
  return cat.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

type CategoryFilter = string;

function groupedKeyRows({ alt, ctrl }: KeyNames): { title: string; rows: [string, string][] }[] {
  return [
    {
      title: "Command bar",
      rows: [
        ["Any letter", "Focuses the command bar"],
        ["Enter", "Runs the command as a new tab in the focused window"],
        ["Shift+Enter", "Runs the command in the focused window, replacing it"],
        [`${alt}+Enter`, "Runs the command in a new split window"],
        ["Tab", "Accepts the suggestion"],
        ["Up, Down", "Command history when the bar is empty"],
        ["Esc", "Clears the bar, closes an open dialog, or closes the focused window"],
      ],
    },
    {
      title: "Windows & tabs",
      rows: [
        [`${ctrl}+W`, "Closes the focused tab or window"],
        [`${ctrl}+Shift+T`, "Reopens the last closed tab or window"],
        [`${ctrl}+1 to 9`, "Focuses window 1 to 9"],
        [`${ctrl}+Left, ${ctrl}+Right`, "Previous and next sub-page tab"],
        ["F1", "Help for the focused window"],
        [`${alt}+Arrow`, "Focuses the window to the left, right, above or below"],
        [`${alt}+Shift+Arrow`, "Moves the focused window to that side"],
        [`${alt}+= and ${alt}+−`, "Grows or shrinks the focused window"],
        [`${alt}+M`, "Maximises or restores the focused window"],
        [`${alt}+F`, "Floats the focused window, or docks it again"],
        [`${alt}+[ and ${alt}+]`, "Previous and next tab in the focused group"],
      ],
    },
    {
      title: "Mouse",
      rows: [
        ["Drag a title bar", "Moves the window, or stacks it as a tab"],
        ["Double-click a title bar", "Maximises or restores the window"],
        ["Drag a divider", "Resizes the windows either side of it"],
      ],
    },
  ];
}

/** Key rows for the platform. Alt and Ctrl are named as the computer names them. */
export function keyRows(names: KeyNames): [string, string][] {
  return groupedKeyRows(names).flatMap((g) => g.rows);
}

function modeFromEvent(e?: MouseEvent): OpenMode {
  if (e?.altKey) return "split";
  if (e?.shiftKey) return "replace";
  return "tab";
}

function matchesQuery(q: string, parts: (string | undefined)[]): boolean {
  if (q === "") return true;
  return parts.some((p) => p !== undefined && p.toLowerCase().includes(q));
}

function KeysSection({ filter = "" }: { filter?: string }) {
  const platform = detectPlatform();
  const q = filter.trim().toLowerCase();
  const groups = groupedKeyRows(keyNames(platform))
    .map((g) => ({ ...g, rows: g.rows.filter(([k, v]) => matchesQuery(q, [g.title, k, v])) }))
    .filter((g) => g.rows.length > 0);
  if (q !== "" && groups.length === 0) return null;
  return (
    <section data-testid="help-keys">
      <h3 className="page__subheading">Keys</h3>
      <div className="help__keys-grid">
        {groups.map((g) => (
          <div key={g.title} className="help__keys-group">
            <div className="help__keys-title muted">{g.title}</div>
            <dl className="page__list">
              {g.rows.map(([k, v]) => (
                <div key={k} className="page__item">
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
      <p className="muted">
        On a Mac, use Control, not Command, for the Ctrl keys. Option is the Mac&apos;s Alt key. Control with Left or
        Right also switches desktops on a Mac unless turned off in System Settings, Keyboard, Keyboard Shortcuts,
        Mission Control.
      </p>
    </section>
  );
}

const TICKER_TEXT = {
  none: "Takes no ticker.",
  optional: "Ticker is optional. Without one it uses the active ticker, or shows the whole book.",
  required: "Needs a ticker.",
} as const;

const CLICK_HINT = "Click to open tab · Shift+Click to replace · Alt+Click to split";

export function HelpPage({ command, windowId }: { command: string | null; windowId?: string }) {
  return command === null ? <HelpAll windowId={windowId} /> : <HelpOne command={command} windowId={windowId} />;
}

function useHelpActions(windowId?: string) {
  const registry = useRegistry();

  const openFeature = (manifest: FeatureManifest, subpage = "", e?: MouseEvent) => {
    const ws = useWindowsStore.getState();
    const takesTicker = manifest.ticker !== "none";
    const ticker = takesTicker ? selectActiveTicker(ws) : null;
    ws.openWindow({
      content: { kind: "open", command: manifest.command, subpage, options: {} },
      ticker,
      takesTicker,
      mode: modeFromEvent(e),
    });
  };

  const openHelpTopic = (topic: string | null) => {
    const ws = useWindowsStore.getState();
    if (windowId) {
      ws.navigate(windowId, { kind: "help", command: topic });
    } else {
      ws.openWindow({ content: { kind: "help", command: topic }, mode: "tab" });
    }
  };

  const runExample = (example: string, e?: MouseEvent) => {
    const mode = modeFromEvent(e);
    const activeTicker = selectActiveTicker(useWindowsStore.getState());
    void parseCommand(example, { registry, activeTicker, lookupTicker }).then((res) => {
      execute(res, { registry, mode });
    });
  };

  const openMenu = (manifest: FeatureManifest) => {
    const ws = useWindowsStore.getState();
    const takesTicker = manifest.ticker !== "none";
    const ticker = takesTicker ? selectActiveTicker(ws) : null;
    if (windowId) {
      ws.navigate(windowId, { kind: "menu", command: manifest.command });
    } else {
      ws.openWindow({ content: { kind: "menu", command: manifest.command }, ticker, takesTicker, mode: "tab" });
    }
  };

  return { registry, openFeature, openHelpTopic, runExample, openMenu };
}

function HelpAll({ windowId }: { windowId?: string }) {
  const { registry, openFeature, openHelpTopic } = useHelpActions(windowId);
  const all = registry.list();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const q = query.trim().toLowerCase();

  const categories = useMemo(() => {
    const set = new Set<string>(DISPLAY_CATEGORIES);
    for (const m of all) {
      set.add(displayCategoryOf(m));
    }
    return Array.from(set).sort(compareCategories);
  }, [all]);

  const countByCategory = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of all) {
      const cat = displayCategoryOf(m);
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    return counts;
  }, [all]);

  const filteredByCategory = useMemo(() => {
    const map = new Map<string, FeatureManifest[]>();
    for (const cat of categories) {
      const items = all
        .filter((m) => {
          if (displayCategoryOf(m) !== cat) return false;
          const subpageTerms = Object.entries(m.subpages).flatMap(([k, def]) => [k, def.title]);
          return matchesQuery(q, [m.command, m.title, m.description, cat, ...m.aliases, ...subpageTerms, ...(m.keywords ?? [])]);
        })
        .sort((a, b) => (a.menuOrder ?? 999) - (b.menuOrder ?? 999) || a.command.localeCompare(b.command));
      map.set(cat, items);
    }
    return map;
  }, [all, categories, q]);

  const filteredShell = useMemo(
    () => RESERVED_WORDS.filter((w) => matchesQuery(q, [w, SHELL_COMMAND_HELP[w]])),
    [q],
  );

  const tabs: { id: CategoryFilter; label: string; count: number }[] = [
    { id: "all", label: "All", count: all.length + RESERVED_WORDS.length },
    ...categories.map((cat) => ({ id: cat, label: cat, count: countByCategory.get(cat) ?? 0 })),
    { id: "shell", label: "Shell", count: RESERVED_WORDS.length },
    { id: "keys", label: "Keys", count: keyRows(keyNames(detectPlatform())).length },
  ];

  const showCategory = (cat: string) => category === "all" || category === cat;
  const showShell = (category === "all" || category === "shell") && filteredShell.length > 0;
  const showKeys = category === "all" || category === "keys";

  const hasFeatureMatch = categories.some((cat) => (filteredByCategory.get(cat)?.length ?? 0) > 0);
  const hasAnyMatch =
    (all.length === 0 && q === "") ||
    categories.some((cat) => showCategory(cat) && (filteredByCategory.get(cat)?.length ?? 0) > 0) ||
    showShell ||
    (showKeys && (q === "" || keyRows(keyNames(detectPlatform())).some(([k, v]) => matchesQuery(q, [k, v]))));

  return (
    <div className="page" data-testid="help-all">
      <div className="help__toolbar">
        <div className="help__toolbar-top">
          <h2 className="page__heading help__heading">Commands</h2>
          <input
            type="search"
            className="help__search"
            aria-label="Filter commands"
            placeholder="Filter commands, aliases, sub-pages, or keys..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="help__tabs" role="tablist" aria-label="Help categories">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={category === t.id}
              className={category === t.id ? "help__tab help__tab--active" : "help__tab"}
              onClick={() => setCategory(t.id)}
            >
              {t.label} <span className="help__tab-count">{t.count}</span>
            </button>
          ))}
        </div>
      </div>

      {all.length === 0 && (category === "all" || categories.includes(category)) ? (
        <EmptyState>No features yet. Features are added from briefs in features/.</EmptyState>
      ) : null}

      {all.length > 0 && !hasAnyMatch ? (
        <EmptyState>No help entries match &ldquo;{query.trim()}&rdquo;.</EmptyState>
      ) : null}

      {all.length > 0 &&
        hasFeatureMatch &&
        categories.map((cat) => {
          if (!showCategory(cat)) return null;
          const items = filteredByCategory.get(cat) ?? [];
          if (items.length === 0) return null;
          return (
            <section key={cat} data-testid={`help-group-${categorySlug(cat)}`}>
              <h3 className="page__subheading">{cat}</h3>
              <div className="help__grid">
                {items.map((m) => {
                  const subpages = Object.entries(m.subpages).filter(([k]) => k !== "");
                  return (
                    <div key={m.command} className="help__row">
                      <div className="help__row-main">
                        <div className="help__row-head">
                          <button
                            type="button"
                            className="help__cmd"
                            title={`${CLICK_HINT}`}
                            onClick={(e) => openFeature(m, "", e)}
                          >
                            {m.command}
                          </button>
                          {m.aliases.length > 0 && (
                            <span className="muted help__aliases"> ({m.aliases.join(", ")})</span>
                          )}
                          <span className="help__pills">
                            {m.ticker === "required" && <span className="help__pill">ticker</span>}
                            {m.ticker === "optional" && <span className="help__pill">ticker optional</span>}
                            {m.minRole !== "view" && <span className="help__pill help__pill--role">{m.minRole}</span>}
                          </span>
                        </div>
                        <div className="help__desc">
                          {m.title}. {m.description}
                        </div>
                        {subpages.length > 0 && (
                          <div className="help__subpages">
                            {subpages.map(([subKey, def]) => (
                              <button
                                key={subKey}
                                type="button"
                                className="help__chip"
                                title={`${m.command} ${subKey} — ${def.title}`}
                                onClick={(e) => openFeature(m, subKey, e)}
                              >
                                {subKey}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="help__row-actions">
                        <button
                          type="button"
                          className="help__docs"
                          aria-label={`Help for ${m.command}`}
                          onClick={() => openHelpTopic(m.command)}
                        >
                          Docs
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}

      {showShell && (
        <section data-testid="help-shell">
          <h3 className="page__subheading">Shell commands</h3>
          <div className="help__grid">
            {filteredShell.map((w) => (
              <div key={w} className="help__row">
                <div className="help__row-main">
                  <div className="help__row-head">
                    <button type="button" className="help__cmd" onClick={() => openHelpTopic(w)}>
                      {w}
                    </button>
                    <ShellQuickActions word={w} openHelpTopic={openHelpTopic} />
                  </div>
                  <div className="help__desc">{SHELL_COMMAND_HELP[w]}</div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {showKeys && <KeysSection filter={q} />}
    </div>
  );
}

function ShellQuickActions({
  word,
  openHelpTopic,
}: {
  word: ReservedWord;
  openHelpTopic: (topic: string | null) => void;
}) {
  if (word === "MENU") {
    return (
      <span className="help__actions">
        <button
          type="button"
          className="help__chip"
          onClick={() => useWindowsStore.getState().openWindow({ content: { kind: "menu", command: null }, mode: "tab" })}
        >
          Open menu
        </button>
      </span>
    );
  }
  if (word === "GO") {
    return (
      <span className="help__actions">
        <button
          type="button"
          className="help__chip"
          onClick={() => useWindowsStore.getState().openWindow({ content: { kind: "go" }, mode: "tab" })}
        >
          Open GO
        </button>
      </span>
    );
  }
  if (word === "LAYOUT") {
    return (
      <span className="help__actions">
        <button
          type="button"
          className="help__chip"
          onClick={() => useWindowsStore.getState().openWindow({ content: { kind: "layouts" }, mode: "tab" })}
        >
          Open layouts
        </button>
      </span>
    );
  }
  if (word === "SET") {
    return (
      <span className="help__actions">
        <button type="button" className="help__chip" onClick={() => useThemeStore.getState().setTheme("light")}>
          Light
        </button>
        <button type="button" className="help__chip" onClick={() => useThemeStore.getState().setTheme("dark")}>
          Dark
        </button>
        <button type="button" className="help__chip" onClick={() => useWindowsStore.getState().clearActiveTicker()}>
          Clear ticker
        </button>
      </span>
    );
  }
  if (word === "HELP") {
    return (
      <span className="help__actions">
        <button type="button" className="help__chip" onClick={() => openHelpTopic(HELP_KEYS_TOPIC)}>
          Keys
        </button>
      </span>
    );
  }
  if (word === "REFRESH") {
    return (
      <span className="help__actions">
        <button
          type="button"
          className="help__chip"
          onClick={() => useWindowsStore.getState().refreshAllWindows()}
        >
          Refresh all
        </button>
      </span>
    );
  }
  if (word === "CLEAR" || word === "CLR") {
    return (
      <span className="help__actions">
        <button type="button" className="help__chip" onClick={() => useWindowsStore.getState().clearActiveTicker()}>
          Clear ticker
        </button>
      </span>
    );
  }
  return null;
}

function HelpOne({ command, windowId }: { command: string; windowId?: string }) {
  const { registry, openFeature, openHelpTopic, runExample, openMenu } = useHelpActions(windowId);

  const backBar = (
    <div className="help__back-bar">
      <button type="button" className="help__back" onClick={() => openHelpTopic(null)}>
        ← All commands
      </button>
    </div>
  );

  if (command.toUpperCase() === HELP_KEYS_TOPIC) {
    return (
      <div className="page">
        {backBar}
        <KeysSection />
      </div>
    );
  }
  const manifest = registry.resolve(command);
  if (manifest) {
    return (
      <ManifestHelp
        manifest={manifest}
        backBar={backBar}
        openFeature={openFeature}
        openHelpTopic={openHelpTopic}
        runExample={runExample}
        openMenu={openMenu}
      />
    );
  }
  if (isReserved(command)) {
    const word = command.toUpperCase() as ReservedWord;
    return (
      <div className="page">
        {backBar}
        <h2 className="page__heading">{word}</h2>
        <p>{SHELL_COMMAND_HELP[word]}</p>
        <div className="help__one-actions">
          <ShellQuickActions word={word} openHelpTopic={openHelpTopic} />
        </div>
      </div>
    );
  }
  return (
    <div className="page">
      {backBar}
      <EmptyState>Unknown command {command}. Type HELP for the list.</EmptyState>
    </div>
  );
}

function ManifestHelp({
  manifest: m,
  backBar,
  openFeature,
  openHelpTopic,
  runExample,
  openMenu,
}: {
  manifest: FeatureManifest;
  backBar: React.ReactNode;
  openFeature: (manifest: FeatureManifest, subpage?: string, e?: MouseEvent) => void;
  openHelpTopic: (topic: string | null) => void;
  runExample: (example: string, e?: MouseEvent) => void;
  openMenu: (manifest: FeatureManifest) => void;
}) {
  const registry = useRegistry();
  const subpages = Object.entries(m.subpages);
  const options = Object.entries(m.options);
  const category = displayCategoryOf(m);
  const related = registry.list().filter((other) => displayCategoryOf(other) === category && other.command !== m.command);
  return (
    <div className="page" data-testid="help-one">
      {backBar}
      <div className="help__one-header">
        <h2 className="page__heading help__heading">
          {m.command} <span className="muted">{m.title}</span>
        </h2>
        <div className="help__one-actions">
          <button
            type="button"
            className="help__primary"
            title={CLICK_HINT}
            onClick={(e) => openFeature(m, "", e)}
          >
            Open {m.command}
          </button>
          {subpages.length > 1 && (
            <button type="button" className="help__docs" onClick={() => openMenu(m)}>
              Menu
            </button>
          )}
        </div>
      </div>
      <p>{m.description}</p>
      {m.aliases.length > 0 && <p className="muted">Aliases: {m.aliases.join(", ")}</p>}
      <h3 className="page__subheading">Ticker</h3>
      <p>{TICKER_TEXT[m.ticker]}</p>
      <h3 className="page__subheading">Sub-pages</h3>
      <dl className="page__list">
        {subpages.map(([key, def]) => (
          <div key={key} className="page__item help__subpage-item">
            <dt>
              <button
                type="button"
                className="page__link help__subpage-link"
                title={CLICK_HINT}
                onClick={(e) => openFeature(m, key, e)}
              >
                {key === "" ? "(default)" : key}
              </button>
            </dt>
            <dd>{def.title}</dd>
          </div>
        ))}
      </dl>
      <h3 className="page__subheading">Options</h3>
      {options.length === 0 ? (
        <p className="muted">None.</p>
      ) : (
        <dl className="page__list">
          {options.map(([name, type]) => (
            <div key={name} className="page__item">
              <dt>{name}=</dt>
              <dd>{type}</dd>
            </div>
          ))}
        </dl>
      )}
      <h3 className="page__subheading">Examples</h3>
      {m.examples.length === 0 ? (
        <p className="muted">None.</p>
      ) : (
        <ul className="help__examples">
          {m.examples.map((ex) => (
            <li key={ex}>
              <button
                type="button"
                className="help__example"
                title="Click to run example"
                onClick={(e) => runExample(ex, e)}
              >
                {ex}
              </button>
            </li>
          ))}
        </ul>
      )}
      {m.minRole !== "view" && <p className="muted">Needs role {m.minRole}.</p>}
      {related.length > 0 && (
        <section>
          <h3 className="page__subheading">Related commands</h3>
          <div className="help__related">
            {related.map((other) => (
              <button
                key={other.command}
                type="button"
                className="help__chip"
                onClick={() => openHelpTopic(other.command)}
              >
                {other.command}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
