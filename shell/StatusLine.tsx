import { useEffect, useState } from "react";
import { formatTimestamp } from "@shared/format";
import { useAuthStore } from "./auth/authStore";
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

/** Bottom line: who is signed in, the active ticker, and UK time. */
export function StatusLine() {
  const user = useAuthStore((s) => s.user);
  const ticker = useWindowsStore(selectActiveTicker);
  const now = useNow();
  return (
    <footer className="statusline">
      <span>
        {user?.initials ?? "-"} <span className="muted">{user?.role ?? ""}</span>
      </span>
      <span>
        <span className="muted">Ticker</span> {ticker ?? "-"}
      </span>
      <span className="statusline__spacer" />
      <span className="num">{formatTimestamp(now)}</span>
    </footer>
  );
}
