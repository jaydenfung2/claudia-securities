import { useCallback, useEffect, type ReactNode } from "react";
import { api, ApiError } from "@shared/api";
import { ErrorState, LoadingRows } from "@shared/ui";
import { useAuthStore, type AuthUser } from "./authStore";
import { devFallbackUser } from "./devFallback";
import { SessionEnded } from "./SessionEnded";
import { SignInButton } from "./SignInButton";
import "./auth.css";

/** Renders nothing but a status line until /api/me succeeds. */
export function AuthGate({ children }: { children: ReactNode }) {
  const phase = useAuthStore((s) => s.phase);
  const devFallback = useAuthStore((s) => s.devFallback);

  const load = useCallback(async (isCancelled: () => boolean = () => false) => {
    const { setUser, setPhase } = useAuthStore.getState();
    setPhase("loading");
    try {
      const res = await api.get<{ user: AuthUser }>("/api/me");
      if (!isCancelled()) setUser(res.user);
    } catch (err) {
      if (isCancelled()) return;
      const fake = devFallbackUser(err);
      if (fake) setUser(fake, true);
      else if (err instanceof ApiError && err.status === 401) setPhase("unauthenticated");
      else if (err instanceof ApiError && err.status === 403) setPhase("forbidden");
      else setPhase("error");
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void load(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [load]);

  if (phase === "loading") return <div className="auth-screen"><LoadingRows rows={3} /></div>;
  if (phase === "unauthenticated") return <div className="auth-screen"><p>Not signed in. Reload to sign in.</p><SignInButton /></div>;
  if (phase === "forbidden") {
    return <div className="auth-screen"><p>Your account is not set up for this terminal. Ask an admin.</p></div>;
  }
  if (phase === "error") {
    return (
      <div className="auth-screen">
        <ErrorState message="Could not load your account." onRetry={() => void load()} />
      </div>
    );
  }
  return (
    <>
      {import.meta.env.DEV && devFallback && <div className="auth-banner" role="status">API not running, using local dev user</div>}
      {children}
      <SessionEnded />
    </>
  );
}
