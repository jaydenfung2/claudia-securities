import { useCallback, useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import {
  ActiveTickerContext,
  OpenCommandContext,
  OptionsContext,
  SubpageContext,
  WindowStatusContext,
  type OpenCommandOptions,
  type WindowStatus,
} from "@shared/ui";
import { formatClock } from "@shell/clock";
import { useRegistry } from "@shell/registryContext";
import { FeaturePage } from "@shell/pages/FeaturePage";
import { HelpPage } from "@shell/pages/HelpPage";
import { LayoutsPage } from "@shell/pages/LayoutsPage";
import { MenuPage } from "@shell/pages/MenuPage";
import { SearchPage } from "@shell/pages/SearchPage";
import { getDockController } from "./layout";
import { useWindowsStore, type WindowState } from "./windowsStore";
import "./window.css";

/** "Updated" time per window, published by the frame so the tab header can show it. */
const useUpdatedStore = create<{ at: Record<string, string | null | undefined> }>()(() => ({ at: {} }));

function ageText(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s old`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min old`;
  return `${Math.round(seconds / 3600)} h old`;
}

/** Title split into the part inactive tabs keep (number, command, ticker) and the detail. */
function titleParts(w: WindowState): { main: string[]; detail: string[] } {
  const c = w.content;
  switch (c.kind) {
    case "open":
      return { main: [c.command, w.ticker ?? ""].filter(Boolean), detail: [c.subpage].filter(Boolean) };
    case "menu":
      return { main: [c.command ?? "MENU", w.ticker ?? ""].filter(Boolean), detail: c.command ? ["MENU"] : c.group ? [c.group] : [] };
    case "go":
      return { main: ["GO"], detail: [] };
    case "help":
      return { main: ["HELP", c.command ?? ""].filter(Boolean), detail: [] };
    case "search":
      return { main: ["SEARCH", c.text], detail: [] };
    case "layouts":
      return { main: ["LAYOUT"], detail: [] };
  }
}

/**
 * The window's title bar, rendered by the dock as the group's tab. It is the
 * drag handle. Inactive tabs show only number, command and ticker (the rest is
 * hidden by CSS from the dockview tab state). Double-click maximises.
 */
export function WindowTab({ id }: { id: string }) {
  const win = useWindowsStore((s) => s.windows.find((w) => w.id === id));
  const focused = useWindowsStore((s) => s.focusedId === id);
  const index = useWindowsStore((s) => s.windows.findIndex((w) => w.id === id));
  const updated = useUpdatedStore((s) => s.at[id]);
  if (!win) return null;
  const { cycleLinkGroup, closeWindow } = useWindowsStore.getState();
  const { main, detail } = titleParts(win);
  const link = win.linkGroup;
  return (
    <div
      className={focused ? "win__title win__title--focused" : "win__title"}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        getDockController()?.toggleMaximise();
      }}
    >
      <span className="win__index muted">{index + 1}</span>
      <span className="win__name">{main.join("  ")}</span>
      {detail.length > 0 && <span className="win__sub">{detail.join("  ")}</span>}
      <span className="win__spacer" />
      <button
        type="button"
        className="win__link win__extra"
        aria-label={link === 0 ? "No link group. Click to link." : `Link group ${link}. Click to change.`}
        title="Link group"
        onClick={() => cycleLinkGroup(id)}
      >
        <span
          className={link === 0 ? "win__dot win__dot--none" : "win__dot"}
          style={link === 0 ? undefined : { background: `var(--color-link${link})` }}
        />
        <span className="muted">{link === 0 ? "no link" : `link ${link}`}</span>
      </button>
      {win.content.kind === "open" && (
        <span className="win__updated win__extra muted">updated {updated ? formatClock(updated) : "-"}</span>
      )}
      <button
        type="button"
        className="win__close win__extra"
        aria-label="Close window"
        onClick={() => closeWindow(id)}
      >
        ×
      </button>
    </div>
  );
}

/** Window chrome (doc 07): title bar, sub-page tabs, body, status bar. */
export function WindowFrame({ id }: { id: string }) {
  const win = useWindowsStore((s) => s.windows.find((w) => w.id === id));
  if (!win) return null;
  const c = win.content;
  // A new page gets a fresh status, so the key changes with the page.
  const key = c.kind === "open" ? `${c.command}/${c.subpage}` : c.kind;
  return <FrameInner key={key} win={win} />;
}

function FrameInner({ win }: { win: WindowState }) {
  const registry = useRegistry();
  const focused = useWindowsStore((s) => s.focusedId === win.id);
  const { focusWindow, setSubpage, setOptions } = useWindowsStore.getState();
  const [status, setStatus] = useState<WindowStatus>({});
  const patchStatus = useCallback((patch: WindowStatus) => {
    setStatus((prev) => {
      const keys = Object.keys(patch) as (keyof WindowStatus)[];
      return keys.every((k) => prev[k] === patch[k]) ? prev : { ...prev, ...patch };
    });
  }, []);

  useEffect(() => {
    const at = status.updatedAt;
    useUpdatedStore.setState((u) => (u.at[win.id] === at ? u : { at: { ...u.at, [win.id]: at } }));
  }, [win.id, status.updatedAt]);

  useEffect(() => {
    return () => {
      useUpdatedStore.setState((u) => {
        if (!(win.id in u.at)) return u;
        const next = { ...u.at };
        delete next[win.id];
        return { at: next };
      });
    };
  }, [win.id]);

  // Pages set the active ticker of this window's link group (a row click in PORT).
  const setTicker = useCallback(
    (symbol: string) => {
      const { focusWindow: focus, setActiveTicker } = useWindowsStore.getState();
      focus(win.id);
      setActiveTicker(symbol);
    },
    [win.id],
  );

  const openSubpage = useCallback((subpage: string) => setSubpage(win.id, subpage), [setSubpage, win.id]);

  const patchOptions = useCallback(
    (patch: Record<string, string | null>) => setOptions(win.id, patch),
    [setOptions, win.id],
  );

  const openCommand = useCallback(
    (command: string, opts?: OpenCommandOptions) => {
      const m = registry.resolve(command);
      if (!m) return;
      useWindowsStore.getState().openWindow({
        content: {
          kind: "open",
          command: m.command,
          subpage: (opts?.subpage ?? "").toUpperCase(),
          options: opts?.options ?? {},
        },
        ticker: opts?.ticker ?? null,
        takesTicker: m.ticker !== "none",
        mode: opts?.mode ?? "split",
      });
    },
    [registry],
  );

  const c = win.content;
  const manifest = c.kind === "open" ? registry.resolve(c.command) : undefined;
  const tabs = useMemo(() => (manifest ? Object.entries(manifest.subpages) : []), [manifest]);
  const parts = [...titleParts(win).main, ...titleParts(win).detail];

  let body;
  switch (c.kind) {
    case "open":
      body = <FeaturePage command={c.command} subpage={c.subpage} options={c.options} ticker={win.ticker} />;
      break;
    case "menu":
      body = <MenuPage windowId={win.id} command={c.command} />;
      break;
    case "go":
      body = <div className="page" data-testid="go-page">GO</div>;
      break;
    case "help":
      body = <HelpPage command={c.command} windowId={win.id} />;
      break;
    case "search":
      body = <SearchPage text={c.text} />;
      break;
    case "layouts":
      body = <LayoutsPage />;
      break;
  }

  return (
    <WindowStatusContext.Provider value={patchStatus}>
      <ActiveTickerContext.Provider value={setTicker}>
        <SubpageContext.Provider value={openSubpage}>
          <OptionsContext.Provider value={patchOptions}>
          <OpenCommandContext.Provider value={openCommand}>
          <section
            className={focused ? "win win--focused" : "win"}
            aria-label={parts.join(" ")}
            data-window-id={win.id}
            onMouseDown={() => focusWindow(win.id)}
          >
            {tabs.length > 1 && c.kind === "open" && (
              <div className="win__tabs" role="tablist">
                {tabs.map(([key, def]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={key === c.subpage}
                    className={key === c.subpage ? "win__tab win__tab--active" : "win__tab"}
                    onClick={() => setSubpage(win.id, key)}
                  >
                    {def.title}
                  </button>
                ))}
              </div>
            )}
            <div className="win__body">{body}</div>
            <footer className="win__status muted">
              {c.kind !== "open" ? (
                <span>Built-in page</span>
              ) : (
                <>
                  <span>{status.source ? `source ${status.source}` : "no data source"}</span>
                  <span className={status.stale ? "stale" : undefined}>
                    {status.dataAgeSeconds != null ? `data ${ageText(status.dataAgeSeconds)}` : "data age -"}
                  </span>
                  <span>{status.rows != null ? `${status.rows} rows` : "- rows"}</span>
                </>
              )}
            </footer>
          </section>
          </OpenCommandContext.Provider>
          </OptionsContext.Provider>
        </SubpageContext.Provider>
      </ActiveTickerContext.Provider>
    </WindowStatusContext.Provider>
  );
}
