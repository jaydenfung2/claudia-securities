/** The signed-in person, as the local layer needs them (role checks for local routes, SEC contact). */
export interface LocalMe {
  userId: string;
  email: string;
  username: string;
  initials: string;
  role: "view" | "research" | "trade" | "pm" | "admin";
}

let me: LocalMe | null = null;

export const setLocalMe = (m: LocalMe | null): void => {
  me = m;
};
export const getLocalMe = (): LocalMe | null => me;

/** localStorage key for the cached /api/me user, so the app can start offline. */
export const ME_CACHE_KEY = "claudia.me";
