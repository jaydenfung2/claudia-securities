import { useEffect, useRef, useState } from "react";
import { api } from "@shared/api";
import { BUILD_ID } from "@shared/build/buildId";
import { getAppInfo } from "@shared/desktop";
import { evaluateVersion, VERSION_CHECK_INTERVAL_MS, VERSION_CHECK_MIN_GAP_MS, type Meta, type VersionStatus } from "./versionCheck";
import "./version.css";

/**
 * Checks /api/meta on load, every 10 minutes and when the window gets focus (at most once a
 * minute). Shows a banner when a newer build is live, or blocks the app when it is too old.
 * Render only after sign-in.
 */
export function VersionWatcher() {
  const [status, setStatus] = useState<VersionStatus>({ updateAvailable: false, appTooOld: false });
  const lastCheck = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      lastCheck.current = Date.now();
      try {
        const meta = await api.get<Meta>("/api/meta");
        if (cancelled) return;
        const next = evaluateVersion(meta, BUILD_ID, getAppInfo()?.version ?? null, getAppInfo()?.bundled === true);
        setStatus((s) => ({ updateAvailable: s.updateAvailable || next.updateAvailable, appTooOld: next.appTooOld }));
      } catch {
        // Offline or a server error. The next check tries again.
      }
    };
    void check();
    const timer = setInterval(() => void check(), VERSION_CHECK_INTERVAL_MS);
    const onFocus = () => {
      if (Date.now() - lastCheck.current >= VERSION_CHECK_MIN_GAP_MS) void check();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  if (status.appTooOld) {
    return (
      <div className="version-block" role="alert">
        <p>Please update Claudia Securities to keep using it. Restart the app to install the latest version.</p>
      </div>
    );
  }
  if (status.updateAvailable) {
    return (
      <div className="version-banner" role="status">
        <span>A new version is available.</span>
        <button type="button" className="ui-button" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
  return null;
}
