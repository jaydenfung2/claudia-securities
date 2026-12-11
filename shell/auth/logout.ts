import { getAppInfo } from "@shared/desktop/appInfo";
import { signOut as nativeSignOut } from "@shared/platform/native";

export const LOGOUT_URL = "/cdn-cgi/access/logout";

/**
 * Call just before leaving for LOGOUT_URL: clears the fund's data (and the cached sign-in) from this
 * device. The ticker directory and outside-data cache stay.
 */
export function wipeLocalDataOnSignOut(): void {
  try {
    void window.__CLAUDIA_SIGN_OUT__?.().catch(() => undefined);
  } catch {
    // Signing out must never be blocked by cleanup.
  }
}

/**
 * Sign out. In the desktop app the native layer forgets the Access token, wipes the device copy
 * (through window.__CLAUDIA_SIGN_OUT__) and reloads. In a browser, wipe and leave for LOGOUT_URL.
 */
export function signOutNow(navigate: (url: string) => void): void {
  if (getAppInfo()?.bundled) {
    void nativeSignOut().catch(() => undefined);
    return;
  }
  wipeLocalDataOnSignOut();
  navigate(LOGOUT_URL);
}
