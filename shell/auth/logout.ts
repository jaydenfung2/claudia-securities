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
