import { create } from "zustand";
import type { Role } from "@shared/feature/defineFeature";

export interface AuthUser {
  userId: string;
  email: string;
  username: string;
  initials: string;
  role: Role;
}

export type AuthPhase = "loading" | "ok" | "unauthenticated" | "forbidden" | "error" | "unreachable";

interface AuthState {
  phase: AuthPhase;
  user: AuthUser | null;
  /** True only in a dev build when the API is not running. */
  devFallback: boolean;
  setUser: (user: AuthUser, devFallback?: boolean) => void;
  setPhase: (phase: Exclude<AuthPhase, "ok">) => void;
}

export const useAuthStore = create<AuthState>()((set) => ({
  phase: "loading",
  user: null,
  devFallback: false,
  setUser: (user, devFallback = false) => set({ phase: "ok", user, devFallback }),
  setPhase: (phase) => set({ phase, user: null, devFallback: false }),
}));
