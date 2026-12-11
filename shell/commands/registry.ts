import type { FeatureManifest } from "@shared/feature/defineFeature";
import { isReservedForFeature } from "./reserved";

export interface RegistryEntry {
  /** Path of the manifest file when known, used to check the group matches the folder. */
  path?: string;
  manifest: FeatureManifest;
}

export interface Registry {
  /** Resolve a command or alias (case-insensitive) to its manifest. */
  resolve(word: string): FeatureManifest | undefined;
  /** All registered manifests in registration order. */
  list(): FeatureManifest[];
}

export interface BuildResult {
  registry: Registry;
  /** Human-readable validation errors. CI fails when this is non-empty. */
  errors: string[];
}

const WORD_RE = /^[A-Z]{2,6}$/;
const SUBPAGE_RE = /^[A-Z]+$/;
const GROUP_PATH_RE = /(?:^|\/)features\/([^/]+)\/[^/]+\/manifest\.ts$/;

export function buildRegistry(entries: RegistryEntry[]): BuildResult {
  const errors: string[] = [];
  const words = new Map<string, FeatureManifest>();
  const manifests: FeatureManifest[] = [];

  for (const { path, manifest } of entries) {
    const label = `${manifest.command || "(no command)"}${path ? ` (${path})` : ""}`;
    manifests.push(manifest);

    const claimed = [manifest.command, ...manifest.aliases];
    for (const [i, word] of claimed.entries()) {
      const kind = i === 0 ? "command" : "alias";
      if (!WORD_RE.test(word)) {
        errors.push(`${label}: ${kind} "${word}" must be 2 to 6 upper-case letters.`);
      }
      if (isReservedForFeature(word)) {
        errors.push(`${label}: ${kind} "${word}" is a reserved shell word.`);
      }
      const owner = words.get(word);
      if (owner) {
        errors.push(`${label}: ${kind} "${word}" is already used by ${owner.command}.`);
      } else {
        words.set(word, manifest);
      }
    }

    if (!Object.hasOwn(manifest.subpages, "")) {
      errors.push(`${label}: missing default sub-page "" in subpages.`);
    }
    for (const key of Object.keys(manifest.subpages)) {
      if (key !== "" && !SUBPAGE_RE.test(key)) {
        errors.push(`${label}: sub-page key "${key}" must be a single upper-case word.`);
      }
    }

    if (path !== undefined) {
      const m = GROUP_PATH_RE.exec(path);
      if (!m) {
        errors.push(`${label}: path must look like features/<group>/<command>/manifest.ts.`);
      } else if (m[1] !== manifest.group) {
        errors.push(
          `${label}: group "${manifest.group}" does not match folder group "${m[1] ?? ""}".`,
        );
      }
    }
  }

  const registry: Registry = {
    resolve: (word) => words.get(word.toUpperCase()),
    list: () => [...manifests],
  };
  return { registry, errors };
}

/**
 * Build the registry from every features/<group>/<cmd>/manifest.ts.
 * The glob is relative to this file so it works whatever the Vite root is.
 * Works with zero manifests.
 */
export function loadRegistry(): BuildResult {
  const modules = import.meta.glob<{ default: FeatureManifest }>(
    "../../features/**/manifest.ts",
    { eager: true },
  );
  const entries = Object.entries(modules)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, mod]) => ({ path, manifest: mod.default }));
  return buildRegistry(entries);
}
