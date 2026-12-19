import { useEffect, useRef, useState } from "react";
import { api, useConnectivityStore } from "@shared/api";
import { formatTime, formatTimestamp } from "@shared/format";
import { useAuthStore } from "./auth/authStore";
import { signOutNow } from "./auth/logout";
import { selectActiveTicker, useWindowsStore } from "./windows/windowsStore";
import "./statusLine.css";

function useNow(): string {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date().toISOString()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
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
          <button type="button" role="menuitem" className="statusline__menu-item" onClick={() => {
            signOutNow(navigate);
          }}>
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
      onClick={() => openWindow({ content: { kind: "open", command: "ALERT", subpage: "LOG", options: {} }, ticker: null, takesTicker: true, mode: "split" })}
    >
      Alerts: {count}
    </button>
  );
}

/** Bottom line: who is signed in, the active ticker, and UK time. */
export function StatusLine({ navigate = (url: string) => window.location.assign(url) }: { navigate?: (url: string) => void }) {
  const ticker = useWindowsStore(selectActiveTicker);
  const clearActiveTicker = useWindowsStore((s) => s.clearActiveTicker);
  const now = useNow();
  const online = useConnectivityStore((s) => s.online);
  return (
    <footer className="statusline">
      <UserMenu navigate={navigate} />
      <span className="statusline__ticker">
        <span className="muted">Ticker</span> {ticker ?? "-"}
        {ticker && (
          <button
            type="button"
            className="statusline__clear"
            aria-label={`Clear active ticker ${ticker}`}
            title="Unselect active ticker (or type SET TICKER NONE)"
            onClick={() => clearActiveTicker()}
          >
            ×
          </button>
        )}
      </span>
      <AlertBadge />
      {!online && <OfflineNote />}
      <span className="statusline__spacer" />
      <span className="num">{formatTimestamp(now)}</span>
    </footer>
  );
}
