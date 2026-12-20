import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openExternalUrl } from "@shared/platform";
import { useThemeStore } from "@shared/theme";
import {
  ActiveTickerContext,
  EmptyState,
  OpenCommandContext,
  OptionsContext,
  SubpageContext,
  WindowStatusContext,
  type OpenCommandOptions,
  type WindowStatus,
} from "@shared/ui";
import { formatClock } from "@shell/clock";
import { FeaturePage } from "@shell/pages/FeaturePage";
import { HelpPage } from "@shell/pages/HelpPage";
import { LayoutsPage } from "@shell/pages/LayoutsPage";
import { MenuPage } from "@shell/pages/MenuPage";
import { SearchPage } from "@shell/pages/SearchPage";
import { useRegistry } from "@shell/registryContext";
import type { LinkGroup, WindowState } from "@shell/windows/windowTypes";
import {
  broadcastDockBack,
  broadcastPopoutClosed,
  broadcastTicker,
  parsePopoutParams,
  popoutTitle,
  subscribeSync,
} from "./syncChannel";
import "./popout.css";

const LINK_GROUPS: readonly LinkGroup[] = [0, 1, 2, 3, 4];

/** Standalone view for a popped-out terminal window running in its own OS window or browser popup. */
export function PopoutShell() {
  const registry = useRegistry();
  const initial = useMemo(() => parsePopoutParams(), []);
  const [win, setWin] = useState<WindowState | null>(() => initial?.window ?? null);
  const [status, setStatus] = useState<WindowStatus>({});
  const labelRef = useRef<string | null>(initial?.label ?? null);

  // Apply initial theme passed in query params.
  useEffect(() => {
    if (initial?.theme) useThemeStore.getState().setTheme(initial.theme);
  }, [initial?.theme]);

  // Route external links through the native opener in Tauri WebView2.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      const href = anchor.getAttribute("href") ?? "";
      if (!/^https?:\/\//i.test(href)) return;
      if (anchor.origin === window.location.origin) return;
      e.preventDefault();
      void openExternalUrl(href);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  // Keep document title in sync with the popped-out window.
  useEffect(() => {
    if (win) document.title = `${popoutTitle(win)} — Claudia Securities`;
  }, [win]);

  // Sync link-group ticker and theme updates from the main terminal and other pop-outs.
  useEffect(() => {
    return subscribeSync((msg) => {
      if (msg.type === "theme-change") {
        useThemeStore.getState().setTheme(msg.theme);
      } else if (msg.type === "ticker-change") {
        setWin((prev) => {
          if (!prev || !prev.takesTicker || prev.linkGroup !== msg.linkGroup || prev.linkGroup === 0) return prev;
          return prev.ticker === msg.ticker ? prev : { ...prev, ticker: msg.ticker };
        });
      }
    });
  }, []);

  // Notify main window if closed directly.
  useEffect(() => {
    const onBeforeUnload = () => {
      if (labelRef.current) broadcastPopoutClosed(labelRef.current);
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const patchStatus = useCallback((patch: WindowStatus) => {
    setStatus((prev) => {
      const keys = Object.keys(patch) as (keyof WindowStatus)[];
      return keys.every((k) => prev[k] === patch[k]) ? prev : { ...prev, ...patch };
    });
  }, []);

  const setTicker = useCallback((symbol: string) => {
    setWin((prev) => {
      if (!prev || !prev.takesTicker) return prev;
      if (prev.linkGroup !== 0) broadcastTicker(prev.linkGroup, symbol);
      return { ...prev, ticker: symbol };
    });
  }, []);

  const openSubpage = useCallback((subpage: string) => {
    setWin((prev) => (prev && prev.content.kind === "open" ? { ...prev, content: { ...prev.content, subpage } } : prev));
  }, []);

  const patchOptions = useCallback((patch: Record<string, string | null>) => {
    setWin((prev) => {
      if (!prev || prev.content.kind !== "open") return prev;
      const options = { ...prev.content.options };
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) delete options[k];
        else options[k] = v;
      }
      return { ...prev, content: { ...prev.content, options } };
    });
  }, []);

  const openCommand = useCallback(
    (command: string, opts?: OpenCommandOptions) => {
      const m = registry.resolve(command);
      if (!m) return;
      const takesTicker = m.ticker !== "none";
      setWin((prev) => {
        if (!prev) return prev;
        const ticker = takesTicker ? (opts?.ticker ?? prev.ticker) : null;
        if (ticker && prev.linkGroup !== 0) broadcastTicker(prev.linkGroup, ticker);
        return {
          ...prev,
          content: {
            kind: "open",
            command: m.command,
            subpage: (opts?.subpage ?? "").toUpperCase(),
            options: opts?.options ?? {},
          },
          takesTicker,
          ticker,
        };
      });
    },
    [registry],
  );

  const handleDockBack = useCallback(() => {
    if (!win) return;
    broadcastDockBack(win);
    if (labelRef.current) broadcastPopoutClosed(labelRef.current);
    try {
      window.close();
    } catch {
      // Closing may be blocked if not opened by script.
    }
  }, [win]);

  if (!win) {
    return (
      <div className="popout">
        <EmptyState>Invalid pop-out window URL. Close this window and try popping out again.</EmptyState>
      </div>
    );
  }

  const c = win.content;
  const manifest = c.kind === "open" ? registry.resolve(c.command) : undefined;
  const tabs = manifest ? Object.entries(manifest.subpages) : [];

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
              <div className="popout" data-popout-window-id={win.id}>
                <header className="popout__header">
                  <span className="popout__title">{popoutTitle(win)}</span>
                  <span className="popout__spacer" />
                  <div className="popout__links" role="group" aria-label="Link group">
                    {LINK_GROUPS.map((g) => (
                      <button
                        key={g}
                        type="button"
                        className={win.linkGroup === g ? "popout__link-btn popout__link-btn--active" : "popout__link-btn"}
                        aria-pressed={win.linkGroup === g}
                        title={g === 0 ? "No link group" : `Link group ${g}`}
                        onClick={() => setWin((prev) => (prev ? { ...prev, linkGroup: g } : prev))}
                      >
                        <span
                          className={g === 0 ? "popout__dot popout__dot--none" : "popout__dot"}
                          style={g === 0 ? undefined : { background: `var(--color-link${g})` }}
                        />
                        <span>{g === 0 ? "None" : g}</span>
                      </button>
                    ))}
                  </div>
                  <button type="button" className="popout__dock-btn" onClick={handleDockBack}>
                    Dock back
                  </button>
                </header>
                <div className="popout__body">
                  {tabs.length > 1 && c.kind === "open" && (
                    <div className="popout__tabs" role="tablist">
                      {tabs.map(([key, def]) => (
                        <button
                          key={key}
                          type="button"
                          role="tab"
                          aria-selected={key === c.subpage}
                          className={key === c.subpage ? "popout__tab popout__tab--active" : "popout__tab"}
                          onClick={() => openSubpage(key)}
                        >
                          {def.title}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="popout__content">{body}</div>
                </div>
                <footer className="popout__status muted">
                  {c.kind !== "open" ? (
                    <span>Built-in page</span>
                  ) : (
                    <>
                      <span>{status.source ? `source ${status.source}` : "no data source"}</span>
                      <span>updated {status.updatedAt ? formatClock(status.updatedAt) : "-"}</span>
                      <span>{status.rows != null ? `${status.rows} rows` : "- rows"}</span>
                    </>
                  )}
                </footer>
              </div>
            </OpenCommandContext.Provider>
          </OptionsContext.Provider>
        </SubpageContext.Provider>
      </ActiveTickerContext.Provider>
    </WindowStatusContext.Provider>
  );
}
