import { compareSemver } from "@shared/desktop";

export interface Meta {
  buildId: string;
  minAppVersion: string;
}

export interface VersionStatus {
  /** The server runs a different build from this window. */
  updateAvailable: boolean;
  /** Running in the desktop app, and the app is older than the server allows. */
  appTooOld: boolean;
}

/**
 * Decide what the version watcher shows. `appVersion` is null in a browser, which ignores minAppVersion.
 * `bundled`: the screens ship inside the desktop app, so they never match the server's build id and
 * reloading cannot change them. New screens arrive through the app's own updater instead.
 */
export function evaluateVersion(meta: Meta, buildId: string, appVersion: string | null, bundled = false): VersionStatus {
  const updateAvailable = !bundled && meta.buildId !== buildId;
  const appTooOld = appVersion !== null && (compareSemver(appVersion, meta.minAppVersion) ?? 0) < 0;
  return { updateAvailable, appTooOld };
}

export const VERSION_CHECK_INTERVAL_MS = 10 * 60_000;
export const VERSION_CHECK_MIN_GAP_MS = 60_000;
