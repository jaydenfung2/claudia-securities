/** Reloading sends the browser back through Cloudflare Access. */
export function SignInButton({ autoFocus = false }: { autoFocus?: boolean }) {
  return (
    <button type="button" className="ui-button ui-button--primary" autoFocus={autoFocus} onClick={() => window.location.reload()}>
      Sign in
    </button>
  );
}
