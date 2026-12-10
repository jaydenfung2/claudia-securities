import { ApiError } from "@shared/api";
import type { AuthUser } from "./authStore";

/**
 * Dev-only stand-in for /api/me when the Worker is not running. Vite replaces
 * import.meta.env.DEV with false in production builds, so this always returns
 * null there and the fake user is removed from the bundle.
 */
export function devFallbackUser(err: unknown): AuthUser | null {
  if (!import.meta.env.DEV) return null;
  const apiDown =
    err instanceof ApiError && (err.status === 0 || err.status === 404 || err.code === "bad_response");
  if (!apiDown) return null;
  return { userId: "dev", email: "dev@localhost", username: "dev", initials: "DEV", role: "admin" };
}
