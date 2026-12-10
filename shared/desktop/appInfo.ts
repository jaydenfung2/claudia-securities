/** Set by the desktop app on every page it loads. Undefined in a browser. */
export interface ClaudiaAppInfo {
  version: string;
  platform: "macos" | "windows" | "linux";
}

declare global {
  interface Window {
    __CLAUDIA_APP__?: ClaudiaAppInfo;
  }
}

/** The desktop app's version and platform, or null when running in a browser. */
export function getAppInfo(): ClaudiaAppInfo | null {
  if (typeof window === "undefined") return null;
  const info = window.__CLAUDIA_APP__;
  return info && typeof info.version === "string" ? info : null;
}
