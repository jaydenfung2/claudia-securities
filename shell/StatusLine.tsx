import { useEffect, useRef, useState } from "react";
import { api, useConnectivityStore } from "@shared/api";
import { APP_VERSION, GIT_INFO } from "@shared/build/buildId";
import { getAppInfo } from "@shared/desktop";
import { formatTime, formatTimestamp } from "@shared/format";
import { dbGetAll, hasIndexedDb } from "@shared/local/db";
import { syncNow, useLocalDataStore } from "@shared/local";
import { useThemeStore } from "@shared/theme";
import { useAuthStore } from "./auth/authStore";
import { signOutNow } from "./auth/logout";
import { useFeedbackStore } from "./feedbackStore";
import { roleAllows } from "./pages/FeaturePage";
import { selectActiveTicker, selectFocusedWindow, useWindowsStore } from "./windows/windowsStore";
import "./statusLine.css";

function Clock() {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date().toISOString()), 1000);
    return () => clearInterval(t);
  }, []);
  return <span className="num">{formatTimestamp(now)}</span>;
}

function OfflineNote() {
  const lastOnlineAt = useConnectivityStore((s) => s.lastOnlineAt);
  return <span className="statusline__offline">Offline, data from {formatTime(lastOnlineAt).replace(" UK", "")}</span>;
}

function UserMenu({ navigate }: { navigate: (url: string) => void }) {
  const user = useAuthStore((s) => s.user);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  return (
    <span className="statusline__user" ref={ref}>
      <button
        type="button"
        className="statusline__initials"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {user?.initials ?? "-"}
      </button>{" "}
      <span className="muted">{user?.role ?? ""}</span>
      {open && (
        <div className="statusline__menu" role="menu">
          <div className="statusline__menu-info">
            <div>{user?.email ?? ""}</div>
            <div className="muted">{user?.role ?? ""}</div>
          </div>
          <button
            type="button"
            role="menuitem"
            className="statusline__menu-item"
            onClick={() => {
              signOutNow(navigate);
            }}
          >
            Sign out
          </button>
        </div>
      )}
    </span>
  );
}

function AlertBadge() {
  const [count, setCount] = useState(0);
  const phase = useAuthStore((s) => s.phase);
  const openWindow = useWindowsStore((s) => s.openWindow);

  useEffect(() => {
    if (phase !== "ok") return;
    let alive = true;
    const poll = () => {
      void api
        .get<{ events?: { eventId: string }[] }>("/api/alert/events?unacked=1")
        .then((res) => {
          if (alive && Array.isArray(res?.events)) setCount(res.events.length);
        })
        .catch(() => {
          // Quietly ignore when offline, unauthenticated, or before alerts are configured.
        });
    };
    poll();
    const id = setInterval(poll, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [phase]);

  if (count <= 0) return null;
  return (
    <button
      type="button"
      className="statusline__alerts"
      title="Open unacknowledged alerts"
      onClick={() =>
        openWindow({ content: { kind: "open", command: "ALERT", subpage: "LOG", options: {} }, ticker: null, takesTicker: true, mode: "tab" })
      }
    >
      Alerts: {count}
    </button>
  );
}

function PendingSignOffBadge() {
  const userRole = useAuthStore((s) => s.user?.role);
  const phase = useAuthStore((s) => s.phase);
  const version = useLocalDataStore((s) => s.version);
  const openWindow = useWindowsStore((s) => s.openWindow);
  const [count, setCount] = useState(0);
  const isPmOrAdmin = roleAllows(userRole, "pm");

  useEffect(() => {
    if (phase !== "ok" || !isPmOrAdmin || !hasIndexedDb()) {
      setCount(0);
      return;
    }
    let alive = true;
    const readPending = () => {
      void dbGetAll<{ status?: string }>("trades")
        .then((rows) => {
          if (!alive) return;
          setCount(rows.filter((r) => r.status === "proposed").length);
        })
        .catch(() => {
          // Local DB not opened yet or unavailable.
        });
    };
    readPending();
    const id = setInterval(readPending, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [phase, isPmOrAdmin, version]);

  if (!isPmOrAdmin || count <= 0) return null;
  return (
    <button
      type="button"
      className="statusline__signoff"
      title="Open PM trade sign-off queue"
      onClick={() =>
        openWindow({ content: { kind: "open", command: "TRADE", subpage: "SIGN", options: {} }, ticker: null, takesTicker: false, mode: "tab" })
      }
    >
      Sign-off: {count}
    </button>
  );
}

function SyncStatus() {
  const lastSyncAt = useLocalDataStore((s) => s.lastSyncAt);
  const syncing = useLocalDataStore((s) => s.syncing);
  const error = useLocalDataStore((s) => s.error);
  const label = syncing
    ? "Syncing..."
    : lastSyncAt
      ? `Synced ${formatTime(lastSyncAt)}`
      : error
        ? "Sync failed"
        : "Sync";
  return (
    <button
      type="button"
      className="statusline__sync num"
      title={error ? `${error} — click to retry sync` : "Click to sync now"}
      onClick={() => void syncNow({ fresh: true }).catch(() => undefined)}
    >
      {label}
    </button>
  );
}

function FeedbackLogPopover() {
  const history = useFeedbackStore((s) => s.history);
  const clearHistory = useFeedbackStore((s) => s.clearHistory);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  return (
    <span className="statusline__popover-anchor" ref={ref}>
      <button
        type="button"
        className="statusline__btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Recent notifications log"
        onClick={() => setOpen((o) => !o)}
      >
        Log{history.length > 0 ? ` (${history.length})` : ""}
      </button>
      {open && (
        <div className="statusline__menu statusline__menu--right" role="dialog" aria-label="Recent feedback log">
          <div className="statusline__log-head">
            <strong>Recent log</strong>
            {history.length > 0 && (
              <button type="button" className="statusline__btn" onClick={() => clearHistory()}>
                Clear
              </button>
            )}
          </div>
          {history.length === 0 ? (
            <div className="statusline__menu-info muted">No recent messages.</div>
          ) : (
            <ul className="statusline__log-list">
              {history.map((entry) => (
                <li key={entry.id} className="statusline__log-item">
                  <span className={entry.kind === "error" ? "statusline__log-msg--error" : undefined}>
                    {entry.message}
                  </span>
                  <span className="muted num">{formatTime(entry.at).replace(" UK", "")}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </span>
  );
}

function VersionPopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const appInfo = getAppInfo();
  const version = appInfo?.version ?? APP_VERSION;
  const isExperimental =
    Boolean(appInfo?.experimental) ||
    (GIT_INFO.branch !== "main" && GIT_INFO.branch !== "unknown") ||
    version.includes("-");
  const ahead = GIT_INFO.aheadOfMain;
  const recentMain = GIT_INFO.recentInMain;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  return (
    <span className="statusline__popover-anchor" ref={ref}>
      <button
        type="button"
        className={isExperimental ? "statusline__version statusline__version--exp num" : "statusline__version num"}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Show version and branch status"
        onClick={() => setOpen((o) => !o)}
      >
        {isExperimental ? `EXP v${version}` : `v${version}`}
      </button>
      {open && (
        <div className="statusline__menu statusline__menu--right statusline__version-menu" role="dialog" aria-label="Version and branch status">
          <div className="statusline__menu-info">
            <div className="statusline__version-head">
              <strong>v{version}</strong>
              <span className={isExperimental ? "statusline__channel statusline__channel--exp" : "statusline__channel"}>
                {isExperimental ? "Experimental" : "Main"}
              </span>
            </div>
            <div className="muted num">
              {GIT_INFO.branch} · {GIT_INFO.commit}
              {appInfo?.platform ? ` · ${appInfo.platform}` : ""}
            </div>
          </div>
          <div className="statusline__log-head">
            <strong>Not in main yet ({ahead.length})</strong>
          </div>
          {ahead.length === 0 ? (
            <div className="statusline__menu-info muted">Up to date with main.</div>
          ) : (
            <ul className="statusline__log-list">
              {ahead.map((c) => (
                <li key={c.sha} className="statusline__log-item">
                  <span className="statusline__commit-msg">{c.subject}</span>
                  <span className="muted num">{c.sha}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="statusline__log-head statusline__log-head--top">
            <strong>Latest in main{GIT_INFO.mainCommit ? ` (${GIT_INFO.mainCommit})` : ""}</strong>
          </div>
          {recentMain.length === 0 ? (
            <div className="statusline__menu-info muted">No main branch history in this build.</div>
          ) : (
            <ul className="statusline__log-list">
              {recentMain.map((c) => (
                <li key={c.sha} className="statusline__log-item">
                  <span className="statusline__commit-msg">{c.subject}</span>
                  <span className="muted num">{c.sha}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </span>
  );
}

/** Bottom line: user menu, quick launchers, ticker & link dot, badges, sync, theme, log, version, and UK time. */
export function StatusLine({ navigate = (url: string) => window.location.assign(url) }: { navigate?: (url: string) => void }) {
  const ticker = useWindowsStore(selectActiveTicker);
  const focusedWin = useWindowsStore(selectFocusedWindow);
  const clearActiveTicker = useWindowsStore((s) => s.clearActiveTicker);
  const openWindow = useWindowsStore((s) => s.openWindow);
  const online = useConnectivityStore((s) => s.online);
  const theme = useThemeStore((s) => s.name);
  const setTheme = useThemeStore((s) => s.setTheme);
  const linkGroup = focusedWin?.linkGroup ?? 0;

  return (
    <footer className="statusline">
      <UserMenu navigate={navigate} />
      <button
        type="button"
        className="statusline__pill"
        title="Open terminal menu (MENU)"
        onClick={() => openWindow({ content: { kind: "menu", command: null }, mode: "tab" })}
      >
        MENU
      </button>
      <button
        type="button"
        className="statusline__pill"
        title="Open bookmarks & quick launcher (GO)"
        onClick={() => openWindow({ content: { kind: "go" }, mode: "tab" })}
      >
        GO
      </button>
      <button
        type="button"
        className="statusline__pill"
        title="Open window layouts (LAYOUT)"
        onClick={() => openWindow({ content: { kind: "layouts" }, mode: "tab" })}
      >
        LAYOUT
      </button>
      <span className="statusline__ticker">
        <span
          className="statusline__link-dot"
          aria-label={linkGroup === 0 ? "No link group" : `Link group ${linkGroup}`}
          title={linkGroup === 0 ? "No link group" : `Link group ${linkGroup}`}
          style={linkGroup === 0 ? undefined : { background: `var(--color-link${linkGroup})`, borderColor: `var(--color-link${linkGroup})` }}
        />
        <span className="muted">Ticker</span> {ticker ?? "-"}
        {ticker && (
          <button
            type="button"
            className="statusline__clear"
            aria-label={`Clear active ticker ${ticker}`}
            title="Unselect active ticker (or type CLEAR / CLR)"
            onClick={() => clearActiveTicker()}
          >
            ×
          </button>
        )}
      </span>
      <PendingSignOffBadge />
      <AlertBadge />
      {!online && <OfflineNote />}
      <span className="statusline__spacer" />
      <SyncStatus />
      <FeedbackLogPopover />
      <button
        type="button"
        className="statusline__btn"
        aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
        title="Toggle light/dark theme"
        onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
      >
        {theme === "dark" ? "Light" : "Dark"}
      </button>
      <VersionPopover />
      <Clock />
    </footer>
  );
}
