import { getAppInfo } from "@shared/desktop";

export type Platform = "mac" | "windows" | "linux";

interface NavigatorLike {
  userAgentData?: { platform?: string };
  platform?: string;
  userAgent?: string;
}

function fromText(text: string): Platform | null {
  const t = text.toLowerCase();
  if (t === "") return null;
  if (/mac|iphone|ipad|ipod/.test(t)) return "mac";
  if (/win/.test(t)) return "windows";
  if (/linux|x11|cros|android/.test(t)) return "linux";
  return null;
}

/**
 * The computer the terminal runs on. The desktop app says so itself
 * (window.__CLAUDIA_APP__.platform), a browser is asked in order of
 * navigator.userAgentData.platform, navigator.platform, navigator.userAgent.
 * Anything unknown counts as "windows", which shows plain Alt and Ctrl.
 */
export function detectPlatform(nav: NavigatorLike | null = typeof navigator === "undefined" ? null : navigator): Platform {
  const app = getAppInfo();
  if (app) return app.platform === "macos" ? "mac" : app.platform;
  if (nav) {
    for (const text of [nav.userAgentData?.platform, nav.platform, nav.userAgent]) {
      const p = fromText(text ?? "");
      if (p) return p;
    }
  }
  return "windows";
}

export interface KeyNames {
  alt: string;
  ctrl: string;
}

/** Names of the Alt and Ctrl keys for a platform, as shown in HELP. */
export function keyNames(platform: Platform): KeyNames {
  return platform === "mac" ? { alt: "Option (⌥)", ctrl: "Control (⌃)" } : { alt: "Alt", ctrl: "Ctrl" };
}
