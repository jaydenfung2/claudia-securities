import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { DISPLAY_CATEGORIES, displayCategoryOf, type FeatureManifest } from "@shared/feature/defineFeature";
import { EmptyState } from "@shared/ui";
import { useAuthStore } from "@shell/auth/authStore";
import { useRegistry } from "@shell/registryContext";
import { selectActiveTicker, useWindowsStore, type OpenMode } from "@shell/windows/windowsStore";
import { roleAllows } from "./FeaturePage";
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

function modeFromEvent(e?: MouseEvent | KeyboardEvent): OpenMode {
  if (e?.altKey) return "tab";
  if (e?.shiftKey) return "replace";
  return "split";
}

function matchesQuery(m: FeatureManifest, q: string): boolean {
  if (!q) return true;
  const subpageTerms = Object.entries(m.subpages).flatMap(([k, def]) => [k, def.title]);
  const haystack = [
    m.command,
    ...m.aliases,
    m.title,
    m.description,
    m.group,
    m.menuCategory ?? "",
    ...subpageTerms,
    ...(m.keywords ?? []),
  ];
  return haystack.some((term) => term.toLowerCase().includes(q));
}

function matchesGroup(
  m: FeatureManifest,
  group: string,
  knownDisplayCategories: ReadonlySet<string>,
): boolean {
  const g = group.trim().toLowerCase();
  if (!g) return true;
  const cat = displayCategoryOf(m).toLowerCase();
  if (knownDisplayCategories.has(g)) {
    return cat === g;
  }
  return m.group.toLowerCase() === g || cat === g || cat.includes(g);
}

/**
 * Modular manifest-driven terminal menu.
 * - `command === null`: discovers every feature from the registry, grouped by
 *   `displayCategoryOf(manifest)` and ordered by `DISPLAY_CATEGORIES` (plus
 *   custom categories alphabetically), with filter and keyboard nav.
 * - `command !== null`: shows that feature's sub-pages.
 */
export function MenuPage({
  windowId,
  command,
  group,
}: {
  windowId: string;
  command: string | null;
  group?: string;
}) {
  const registry = useRegistry();
  const navigate = useWindowsStore((s) => s.navigate);
  const userRole = useAuthStore((s) => s.user?.role);

  if (command !== null) {
    const manifest = registry.resolve(command);
    if (!manifest) return <EmptyState>{command} is not available.</EmptyState>;
    return (
      <div className="page" data-testid="menu-page">
        <div className="help__back-bar">
          <button
            type="button"
            className="help__back"
            onClick={() => navigate(windowId, { kind: "menu", command: null })}
          >
            ← All commands
          </button>
        </div>
        <h2 className="page__heading">
          {manifest.command} <span className="muted">{manifest.title}</span>
        </h2>
        <p className="muted">{manifest.description}</p>
        <ul className="page__menu">
          {Object.entries(manifest.subpages).map(([key, def]) => (
            <li key={key}>
              <button
                type="button"
                className="page__link"
                onClick={(e) => {
                  if (e.shiftKey || e.altKey) {
                    const ws = useWindowsStore.getState();
                    const takesTicker = manifest.ticker !== "none";
                    ws.openWindow({
                      content: { kind: "open", command: manifest.command, subpage: key, options: {} },
                      ticker: takesTicker ? selectActiveTicker(ws) : null,
                      takesTicker,
                      mode: modeFromEvent(e),
                    });
                    return;
                  }
                  navigate(windowId, { kind: "open", command: manifest.command, subpage: key, options: {} });
                }}
              >
                <span className="page__link-key">{key === "" ? "(default)" : key}</span> {def.title}
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return <MenuAll windowId={windowId} initialGroup={group} userRole={userRole} />;
}

function MenuAll({
  windowId,
  initialGroup,
  userRole,
}: {
  windowId: string;
  initialGroup?: string;
  userRole: ReturnType<typeof useAuthStore.getState>["user"] extends infer U ? (U extends { role: infer R } ? R | undefined : undefined) : undefined;
}) {
  const registry = useRegistry();
  const navigate = useWindowsStore((s) => s.navigate);
  const all = useMemo(() => registry.list(), [registry]);
  const [query, setQuery] = useState("");
  const [activeGroup, setActiveGroup] = useState<string>(initialGroup ?? "");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setActiveGroup(initialGroup ?? "");
  }, [initialGroup]);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of all) {
      const cat = displayCategoryOf(m);
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort(([a], [b]) => compareCategories(a, b));
  }, [all]);

  const knownDisplayCategories = useMemo(
    () => new Set(categories.map(([cat]) => cat.toLowerCase())),
    [categories],
  );

  const q = query.trim().toLowerCase();

  const grouped = useMemo(() => {
    const filtered = all.filter((m) => matchesGroup(m, activeGroup, knownDisplayCategories) && matchesQuery(m, q));
    const map = new Map<string, FeatureManifest[]>();
    for (const m of filtered) {
      const cat = displayCategoryOf(m);
      const list = map.get(cat) ?? [];
      list.push(m);
      map.set(cat, list);
    }
    const entries = Array.from(map.entries()).sort(([a], [b]) => compareCategories(a, b));
    for (const [, list] of entries) {
      list.sort((a, b) => (a.menuOrder ?? 999) - (b.menuOrder ?? 999) || a.command.localeCompare(b.command));
    }
    return entries;
  }, [all, activeGroup, knownDisplayCategories, q]);

  const flatItems = useMemo(() => grouped.flatMap(([, items]) => items), [grouped]);

  useEffect(() => {
    setActiveIdx((prev) => (flatItems.length === 0 ? 0 : Math.min(prev, flatItems.length - 1)));
  }, [flatItems.length]);

  const launch = (m: FeatureManifest, subpage = "", mode: OpenMode = "split") => {
    const ws = useWindowsStore.getState();
    const takesTicker = m.ticker !== "none";
    const ticker = takesTicker ? selectActiveTicker(ws) : null;
    if (mode === "replace") {
      ws.navigate(windowId, { kind: "open", command: m.command, subpage, options: {} });
      return;
    }
    ws.openWindow({
      content: { kind: "open", command: m.command, subpage, options: {} },
      ticker,
      takesTicker,
      mode,
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "ArrowDown") {
      if (flatItems.length === 0) return;
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % flatItems.length);
    } else if (e.key === "ArrowUp") {
      if (flatItems.length === 0) return;
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + flatItems.length) % flatItems.length);
    } else if (e.key === "Enter" && flatItems[activeIdx]) {
      if ((e.target as HTMLElement).tagName === "BUTTON") return;
      e.preventDefault();
      launch(flatItems[activeIdx], "", modeFromEvent(e));
    }
  };

  const indexMap = useMemo(() => {
    const map = new Map<string, number>();
    flatItems.forEach((m, i) => map.set(m.command, i));
    return map;
  }, [flatItems]);

  return (
    <div className="page" data-testid="menu-page" onKeyDown={onKeyDown}>
      <div className="help__toolbar">
        <div className="help__toolbar-top">
          <h2 className="page__heading help__heading">
            Menu {activeGroup && <span className="muted">· {activeGroup}</span>}
          </h2>
          <input
            ref={inputRef}
            type="search"
            className="help__search"
            aria-label="Filter menu"
            placeholder="Filter commands, aliases, sub-pages, keywords..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
          />
          <span className="muted" style={{ fontSize: 11 }}>
            ↑/↓ move · Enter split · Shift+Enter replace · Alt+Enter tab
          </span>
        </div>
        <div className="help__tabs" role="tablist" aria-label="Menu categories">
          <button
            type="button"
            role="tab"
            aria-selected={activeGroup === ""}
            className={activeGroup === "" ? "help__tab help__tab--active" : "help__tab"}
            onClick={() => {
              setActiveGroup("");
              setActiveIdx(0);
            }}
          >
            All <span className="help__tab-count">{all.length}</span>
          </button>
          {categories.map(([cat, count]) => (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={activeGroup.toLowerCase() === cat.toLowerCase()}
              className={activeGroup.toLowerCase() === cat.toLowerCase() ? "help__tab help__tab--active" : "help__tab"}
              onClick={() => {
                setActiveGroup(cat);
                setActiveIdx(0);
              }}
            >
              {cat} <span className="help__tab-count">{count}</span>
            </button>
          ))}
        </div>
      </div>

      {all.length === 0 ? (
        <EmptyState>No features registered.</EmptyState>
      ) : grouped.length === 0 ? (
        <EmptyState>
          No commands match {activeGroup ? `"${activeGroup}"` : ""}
          {q ? ` "${query.trim()}"` : ""}.
        </EmptyState>
      ) : (
        grouped.map(([cat, items]) => (
          <section key={cat} data-testid={`menu-group-${categorySlug(cat)}`}>
            <h3 className="page__subheading">{cat}</h3>
            <div className="help__grid">
              {items.map((m) => {
                const idx = indexMap.get(m.command) ?? -1;
                const isActive = idx === activeIdx;
                const allowed = userRole === undefined ? true : roleAllows(userRole, m.minRole);
                const subpages = Object.entries(m.subpages).filter(([k]) => k !== "");
                return (
                  <div
                    key={m.command}
                    className="help__row"
                    data-active={isActive ? "true" : undefined}
                    data-restricted={allowed ? undefined : "true"}
                    style={{
                      borderColor: isActive ? "var(--color-accent)" : undefined,
                      background: isActive ? "var(--color-accent-soft)" : undefined,
                      opacity: allowed ? 1 : 0.6,
                    }}
                    onMouseEnter={() => setActiveIdx(idx)}
                  >
                    <div className="help__row-main">
                      <div className="help__row-head">
                        <button
                          type="button"
                          className="help__cmd"
                          onClick={(e) => launch(m, "", modeFromEvent(e))}
                          title="Click split · Shift+Click replace · Alt+Click tab"
                        >
                          {m.command}
                        </button>
                        {m.aliases.length > 0 && (
                          <span className="muted help__aliases">({m.aliases.join(", ")})</span>
                        )}
                        <span className="help__pills">
                          {m.ticker === "required" && <span className="help__pill">ticker</span>}
                          {m.minRole !== "view" && (
                            <span className="help__pill help__pill--role" title={`Minimum role: ${m.minRole}`}>
                              {m.minRole}
                            </span>
                          )}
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
                              onClick={(e) => launch(m, subKey, modeFromEvent(e))}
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
                        aria-label={`Sub-pages for ${m.command}`}
                        onClick={() => navigate(windowId, { kind: "menu", command: m.command })}
                      >
                        Pages
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
