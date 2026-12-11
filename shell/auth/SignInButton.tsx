import { getAppInfo } from "@shared/desktop/appInfo";
import { signIn } from "@shared/platform/native";

/** In the desktop app, opens the native sign-in window. In a browser, reloading goes back through Cloudflare Access. */
export function SignInButton({ autoFocus = false }: { autoFocus?: boolean }) {
  const onClick = () => {
    if (getAppInfo()?.bundled) void signIn().catch(() => undefined);
    else window.location.reload();
  };
  return (
    <button type="button" className="ui-button ui-button--primary" autoFocus={autoFocus} onClick={onClick}>
      Sign in
    </button>
  );
}
