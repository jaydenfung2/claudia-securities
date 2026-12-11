import { create } from "zustand";

interface SessionState {
  /** True once the server has said the Cloudflare Access sign-in has expired. */
  signedOut: boolean;
  markSignedOut: () => void;
  reset: () => void;
}

export const useSessionStore = create<SessionState>((set) => ({
  signedOut: false,
  markSignedOut: () => set({ signedOut: true }),
  reset: () => set({ signedOut: false }),
}));
