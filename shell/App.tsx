import { getAppInfo } from "@shared/desktop/appInfo";
import type { Registry } from "./commands/registry";
import { AuthGate } from "./auth/AuthGate";
import { RegistryContext } from "./registryContext";
import { Terminal } from "./Terminal";
import { PopoutShell } from "./popout/PopoutShell";
import { isPopoutLocation } from "./popout/syncChannel";
import { VersionWatcher } from "./version/VersionWatcher";
import { RetiredNotice } from "./RetiredNotice";
import "./app.css";

/** The website is retired. Only the bundled desktop app, or local development (npm run dev), shows the terminal. */
const isRetiredWebsite = (): boolean => getAppInfo()?.bundled !== true && !import.meta.env.DEV;

/** Pass `registry` to inject fixtures. By default the real registry is used. */
export function App({ registry }: { registry?: Registry }) {
  // Before AuthGate, so a retired page makes no API calls.
  if (isRetiredWebsite()) return <RetiredNotice />;
  const popout = typeof window !== "undefined" && isPopoutLocation();
  return (
    <RegistryContext.Provider value={registry ?? null}>
      <div className="app">
        <AuthGate>
          {popout ? (
            <PopoutShell />
          ) : (
            <>
              <VersionWatcher />
              <Terminal />
            </>
          )}
        </AuthGate>
      </div>
    </RegistryContext.Provider>
  );
}
