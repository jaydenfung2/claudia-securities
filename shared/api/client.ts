import { getAppInfo } from "../desktop/appInfo";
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

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  assertApiPath(path);
  const app = getAppInfo();
  const init: RequestInit = {
    method,
    credentials: "same-origin",
    // Access answers an expired cookie with a cross-origin 302. Do not follow it.
    redirect: "manual",
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(app ? { "X-App-Version": app.version, "X-App-Platform": app.platform } : {}),
    },
  };
  if (body !== undefined) init.body = JSON.stringify(body);

  // Read-only while offline. Nothing is queued.
  if (method !== "GET" && !useConnectivityStore.getState().online) {
    throw new ApiError(0, "offline", OFFLINE_MESSAGE);
  }

  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    useConnectivityStore.getState().markOffline();
    throw new ApiError(0, "network", "Could not reach the server.");
  }

  // The server was reachable, even if it says the sign-in has ended.
  useConnectivityStore.getState().markOnline();

  if (res.type === "opaqueredirect" || res.status === 0 || res.status === 401) {
    useSessionStore.getState().markSignedOut();
    throw new ApiError(401, "signed_out", SIGNED_OUT_MESSAGE);
  }

  const text = await res.text();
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

  if (!res.ok) {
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

  if (text === "") return undefined as T;
  if (!parsed) throw new ApiError(res.status, "bad_response", "The server sent a response that is not JSON.");
  return json as T;
}

export const api = {
  get: <T>(path: string): Promise<T> => request<T>("GET", path),
  post: <T>(path: string, body?: unknown): Promise<T> => request<T>("POST", path, body ?? {}),
  patch: <T>(path: string, body?: unknown): Promise<T> => request<T>("PATCH", path, body ?? {}),
  put: <T>(path: string, body?: unknown): Promise<T> => request<T>("PUT", path, body ?? {}),
};
