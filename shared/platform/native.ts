/**
 * Desktop app implementation of Platform. Every call goes to the native Rust layer through Tauri's
 * IPC (window.__TAURI__.core.invoke, available because withGlobalTauri is on). The native layer adds
 * the server address, the sign-in token, the SEC User-Agent and the Twelve Data key.
 *
 * Importing this file registers it. It is only used when the app set window.__CLAUDIA_APP__.bundled.
 */
import { PlatformNetworkError, registerNativePlatform } from "./index";
import type { ExternalSource, ExternalStatus, Platform, RawResponse } from "./index";

interface TauriGlobal {
  core: { invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> };
  event?: { listen(event: string, handler: () => void): Promise<unknown> };
}

declare global {
  interface Window {
    __TAURI__?: TauriGlobal;
  }
}

export const SIGNED_IN_EVENT = "claudia://signed-in";

function tauri(): TauriGlobal {
  const t = typeof window === "undefined" ? undefined : window.__TAURI__;
  if (!t) throw new Error("The app's native layer is not available.");
  return t;
}

function messageOf(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

/** The native layer rejects with the plain string "network" when there was no answer. */
async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await tauri().core.invoke<T>(cmd, args);
  } catch (err) {
    if (messageOf(err) === "network") throw new PlatformNetworkError();
    throw err instanceof Error ? err : new Error(messageOf(err));
  }
}

/**
 * Headers the native layer sets itself and refuses from the page (see header_blocked in
 * desktop/src-tauri/src/native.rs). Dropped here so one stray header cannot fail every call.
 */
const NATIVE_ONLY_HEADER = /^(cookie|host|content-length|transfer-encoding|connection|authorization|user-agent|origin|referer|x-app-.*|cf-.*|proxy-.*|sec-.*)$/i;

export function allowedHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !NATIVE_ONLY_HEADER.test(name)));
}

export const nativePlatform: Platform = {
  kind: "app",
  server(method, path, body, headers) {
    return call<RawResponse>("server_request", {
      method,
      path,
      ...(body !== undefined ? { body } : {}),
      ...(headers !== undefined ? { headers: allowedHeaders(headers) } : {}),
    });
  },
  external(source: ExternalSource, pathAndQuery: string) {
    return call<RawResponse>("external_get", { source, path: pathAndQuery });
  },
  externalStatus() {
    return call<ExternalStatus>("external_status");
  },
  async setContactEmail(email: string) {
    await call<void>("set_contact_email", { email });
  },
  async openExternal(url: string) {
    await call<void>("open_url", { url });
  },
};

/** Opens the sign-in window. When it finishes, the page reloads (see listenForSignIn). */
export function signIn(): Promise<void> {
  return call<void>("sign_in");
}

/** Forgets the sign-in, then the app reloads the page. */
export function signOut(): Promise<void> {
  return call<void>("sign_out");
}

/** Reloads the page when the native layer reports a finished sign-in. */
export function listenForSignIn(reload: () => void = () => window.location.reload()): void {
  void window.__TAURI__?.event?.listen(SIGNED_IN_EVENT, reload);
}

registerNativePlatform(() => (typeof window !== "undefined" && window.__CLAUDIA_APP__?.bundled ? nativePlatform : null));

if (typeof window !== "undefined" && window.__CLAUDIA_APP__?.bundled) listenForSignIn();
