import { getAppInfo } from "../desktop/appInfo";
import { matchLocalRoute } from "../local/router";
import { syncNow } from "../local/sync";
import { getPlatform, PlatformNetworkError, type RawResponse } from "../platform";
import { useConnectivityStore } from "./connectivity";
import { useSessionStore } from "./session";

/** Error thrown for every failed API call. status 0 means the network failed. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

const OFFLINE_MESSAGE = "You're offline. Changes are switched off until the connection is back.";

const SIGNED_OUT_MESSAGE = "Your session has ended. Sign in again.";

function assertApiPath(path: string): void {
  // Relative /api/* only: the browser never calls outside services (doc 06).
  if (!path.startsWith("/api/") || path.startsWith("//") || path.includes("://")) {
    throw new Error(`API paths must be relative /api/* paths, got "${path}"`);
  }
}

function isErrorBody(v: unknown): v is { error: { code?: unknown; message?: unknown } } {
  return typeof v === "object" && v !== null && "error" in v && typeof v.error === "object" && v.error !== null;
}

/** Answers a GET from the device's own data when a local route matches. undefined: not answered locally. */
async function tryLocal<T>(path: string): Promise<{ value: T } | undefined> {
  const q = path.indexOf("?");
  const pathname = q >= 0 ? path.slice(0, q) : path;
  const matched = matchLocalRoute(pathname);
  if (!matched) return undefined;
  try {
    const value = (await matched.route.handler({ path: pathname, params: matched.params, query: new URLSearchParams(q >= 0 ? path.slice(q + 1) : "") })) as T;
    return { value };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    // A broken local copy must not break the screen: ask the server instead.
    return undefined;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  assertApiPath(path);
  if (method === "GET") {
    const local = await tryLocal<T>(path);
    if (local) return local.value;
  }
  const app = getAppInfo();
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    // In the bundled app the native layer adds these itself and refuses them from the page.
    ...(app && getPlatform().kind !== "app" ? { "X-App-Version": app.version, "X-App-Platform": app.platform } : {}),
  };
  const payload = body !== undefined ? JSON.stringify(body) : undefined;

  // Read-only while offline. Nothing is queued.
  if (method !== "GET" && !useConnectivityStore.getState().online) {
    throw new ApiError(0, "offline", OFFLINE_MESSAGE);
  }

  let res: RawResponse;
  try {
    res = await getPlatform().server(method, path, payload, headers);
  } catch (e) {
    if (!(e instanceof PlatformNetworkError)) {
      // The app's native layer refused the call (not a connection problem): show why.
      throw new ApiError(500, "app_error", e instanceof Error && e.message ? e.message : "The app could not make that request.");
    }
    useConnectivityStore.getState().markOffline();
    throw new ApiError(0, "network", "Could not reach the server.");
  }

  // The server was reachable, even if it says the sign-in has ended.
  useConnectivityStore.getState().markOnline();

  if (res.status === 0 || res.status === 401) {
    useSessionStore.getState().markSignedOut();
    throw new ApiError(401, "signed_out", SIGNED_OUT_MESSAGE);
  }

  const text = res.body;
  let json: unknown;
  let parsed = false;
  if (text !== "") {
    try {
      json = JSON.parse(text);
      parsed = true;
    } catch {
      parsed = false;
    }
  }

  if (res.status < 200 || res.status >= 300) {
    if (parsed && isErrorBody(json)) {
      const { code, message } = json.error;
      throw new ApiError(
        res.status,
        typeof code === "string" ? code : "error",
        typeof message === "string" ? message : `Request failed (${res.status}).`,
      );
    }
    throw new ApiError(res.status, "error", `Request failed (${res.status}).`);
  }

  // The device's copy catches up with what this write changed.
  // (Layout autosaves are personal, not shared data, so they do not trigger a sync.)
  if (method !== "GET" && !path.startsWith("/api/layouts")) void syncNow({ fresh: true }).catch(() => undefined);

  if (text === "") return undefined as T;
  if (!parsed) throw new ApiError(res.status, "bad_response", "The server sent a response that is not JSON.");
  return json as T;
}

export const api = {
  get: <T>(path: string): Promise<T> => request<T>("GET", path),
  post: <T>(path: string, body?: unknown): Promise<T> => request<T>("POST", path, body ?? {}),
  patch: <T>(path: string, body?: unknown): Promise<T> => request<T>("PATCH", path, body ?? {}),
  put: <T>(path: string, body?: unknown): Promise<T> => request<T>("PUT", path, body ?? {}),
  delete: <T>(path: string): Promise<T> => request<T>("DELETE", path),
};
