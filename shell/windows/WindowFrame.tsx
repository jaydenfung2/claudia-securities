import { useCallback, useMemo, useState } from "react";
import { ActiveTickerContext, OptionsContext, SubpageContext, WindowStatusContext, type WindowStatus } from "@shared/ui";
import { formatClock } from "@shell/clock";
import { useRegistry } from "@shell/registryContext";
import { FeaturePage } from "@shell/pages/FeaturePage";
import { HelpPage } from "@shell/pages/HelpPage";
import { MenuPage } from "@shell/pages/MenuPage";
import { SearchPage } from "@shell/pages/SearchPage";
import { useWindowsStore, type WindowState } from "./windowsStore";
import "./window.css";

function ageText(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s old`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min old`;
  return `${Math.round(seconds / 3600)} h old`;
}

function titleParts(w: WindowState): string[] {
  const c = w.content;
  switch (c.kind) {
    case "open":
      return [c.command, w.ticker ?? "", c.subpage].filter(Boolean);
    case "menu":
      return [c.command, w.ticker ?? "", "MENU"].filter(Boolean);
    case "help":
      return ["HELP", c.command ?? ""].filter(Boolean);
    case "search":
      return ["SEARCH", c.text];
  }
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
  const index = useWindowsStore((s) => s.windows.findIndex((w) => w.id === win.id));
  const { focusWindow, closeWindow, cycleLinkGroup, setSubpage, setOptions } = useWindowsStore.getState();
  const [status, setStatus] = useState<WindowStatus>({});
  const patchStatus = useCallback((patch: WindowStatus) => {
    setStatus((prev) => {
      const keys = Object.keys(patch) as (keyof WindowStatus)[];
      return keys.every((k) => prev[k] === patch[k]) ? prev : { ...prev, ...patch };
    });
  }, []);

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

  const c = win.content;
  const manifest = c.kind === "open" ? registry.resolve(c.command) : undefined;
  const tabs = useMemo(() => (manifest ? Object.entries(manifest.subpages) : []), [manifest]);
  const parts = titleParts(win);

  let body;
  switch (c.kind) {
    case "open":
      body = <FeaturePage command={c.command} subpage={c.subpage} options={c.options} ticker={win.ticker} />;
      break;
    case "menu":
      body = <MenuPage windowId={win.id} command={c.command} />;
      break;
    case "help":
      body = <HelpPage command={c.command} />;
      break;
    case "search":
      body = <SearchPage text={c.text} />;
      break;
  }

  const link = win.linkGroup;
  return (
    <WindowStatusContext.Provider value={patchStatus}>
      <ActiveTickerContext.Provider value={setTicker}>
        <SubpageContext.Provider value={openSubpage}>
          <OptionsContext.Provider value={patchOptions}>
          <section
            className={focused ? "win win--focused" : "win"}
            aria-label={parts.join(" ")}
            data-window-id={win.id}
            onMouseDown={() => focusWindow(win.id)}
          >
            <header className="win__title">
              <span className="win__index muted">{index + 1}</span>
              <h1 className="win__name">{parts.join("  ")}</h1>
              <button
                type="button"
                className="win__link"
                aria-label={link === 0 ? "No link group. Click to link." : `Link group ${link}. Click to change.`}
                title="Link group"
                onClick={() => cycleLinkGroup(win.id)}
              >
                <span
                  className={link === 0 ? "win__dot win__dot--none" : "win__dot"}
                  style={link === 0 ? undefined : { background: `var(--color-link${link})` }}
                />
                <span className="muted">{link === 0 ? "no link" : `link ${link}`}</span>
              </button>
              <span className="win__spacer" />
              {c.kind === "open" && (
                <span className="win__updated muted">
                  updated {status.updatedAt ? formatClock(status.updatedAt) : "-"}
                </span>
              )}
              <button type="button" className="win__close" aria-label="Close window" onClick={() => closeWindow(win.id)}>
                ×
              </button>
            </header>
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
          </OptionsContext.Provider>
        </SubpageContext.Provider>
      </ActiveTickerContext.Provider>
    </WindowStatusContext.Provider>
  );
}
