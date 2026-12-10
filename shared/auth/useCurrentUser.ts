import { ROLES, type Role } from "@shared/feature/defineFeature";
import { useAuthStore, type AuthUser } from "@shell/auth/authStore";

export type { AuthUser };

/** The signed-in user (role, initials), or null before sign-in completes. */
export function useCurrentUser(): AuthUser | null {
  return useAuthStore((s) => s.user);
}

/** True when the current user's role is at least `needed`. The server checks roles too. */
export function useHasRole(needed: Role): boolean {
  const role = useAuthStore((s) => s.user?.role);
  return role !== undefined && ROLES.indexOf(role) >= ROLES.indexOf(needed);
}

/** The no-permission line from doc 07. */
export function noPermissionText(needed: Role): string {
  return `Your role cannot do this. Needs ${needed}.`;
}
