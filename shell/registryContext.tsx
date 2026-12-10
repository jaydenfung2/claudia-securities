import { createContext, useContext } from "react";
import { loadRegistry, type Registry } from "@shell/commands/registry";

let loaded: Registry | null = null;

/** Registry built from features/**\/manifest.ts, loaded once. */
export function defaultRegistry(): Registry {
  if (!loaded) {
    const { registry, errors } = loadRegistry();
    if (errors.length) console.error(`Command registry errors:\n${errors.join("\n")}`);
    loaded = registry;
  }
  return loaded;
}

export const RegistryContext = createContext<Registry | null>(null);

/** The registry from the nearest provider, or the real one. */
export function useRegistry(): Registry {
  return useContext(RegistryContext) ?? defaultRegistry();
}
