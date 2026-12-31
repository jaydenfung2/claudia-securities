/** Set by the desktop app on every page it loads. Undefined in a browser. */
export interface ClaudiaAppInfo {
  version: string;
  platform: "macos" | "windows" | "linux";
  /** True when the screens are bundled in the app and network calls go through the native layer. */
  bundled?: boolean;
  /** True when running the side-by-side experimental desktop app build. */
  experimental?: boolean;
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
