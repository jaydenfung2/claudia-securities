import { useSessionStore } from "@shared/api";
import { SignInButton } from "./SignInButton";

/** Blocks the terminal once the Access sign-in has expired mid-session. */
export function SessionEnded() {
  const signedOut = useSessionStore((s) => s.signedOut);
  if (!signedOut) return null;
  return (
    <div className="session-ended">
      <div className="session-ended__box" role="alertdialog" aria-modal="true" aria-labelledby="session-ended-msg">
        <p id="session-ended-msg">Your session has ended. Sign in again.</p>
        <SignInButton autoFocus />
      </div>
    </div>
  );
}
