import type { Registry } from "./commands/registry";
import { AuthGate } from "./auth/AuthGate";
import { RegistryContext } from "./registryContext";
import { Terminal } from "./Terminal";
import { VersionWatcher } from "./version/VersionWatcher";
import "./app.css";

/** Pass `registry` to inject fixtures. By default the real registry is used. */
export function App({ registry }: { registry?: Registry }) {
  return (
    <RegistryContext.Provider value={registry ?? null}>
      <div className="app">
        <AuthGate>
          <VersionWatcher />
          <Terminal />
        </AuthGate>
      </div>
    </RegistryContext.Provider>
  );
}
