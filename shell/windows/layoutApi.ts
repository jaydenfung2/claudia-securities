import { api, ApiError } from "@shared/api/client";
import { getAppInfo } from "@shared/desktop";
import { getPlatform } from "@shared/platform";
import { LAYOUT_SUBCOMMANDS } from "@shell/commands/reserved";
import { LAYOUT_VERSION, type LayoutRecord } from "./layout";

/** Name the server keeps the autosaved layout under. */
export const CURRENT_LAYOUT = "_current";

export const LAYOUT_NAME_RULE = "Layout names are 1 to 20 letters and digits, and cannot be SAVE, DELETE or RESET.";

export type NameCheck = { ok: true; name: string } | { ok: false; message: string };

/** Upper-cases and checks a person's layout name. */
export function checkLayoutName(raw: string): NameCheck {
  const name = raw.toUpperCase();
  if (!/^[A-Z0-9]{1,20}$/.test(name) || (LAYOUT_SUBCOMMANDS as readonly string[]).includes(name)) {
    return { ok: false, message: LAYOUT_NAME_RULE };
  }
  return { ok: true, name };
}

export interface LayoutSummary {
  name: string;
  version: number;
  updatedAt: string;
}

export interface StoredLayout extends LayoutSummary {
  body: unknown;
}

/** The server's layout routes. Injected so tests need no network. */
export interface LayoutApi {
  list(): Promise<LayoutSummary[]>;
  /** Null when there is no such layout. */
  get(name: string): Promise<StoredLayout | null>;
  put(name: string, record: LayoutRecord): Promise<LayoutSummary>;
  /** False when there was no such layout. */
  remove(name: string): Promise<boolean>;
  /** Fire and forget, survives the page closing. Never throws. */
  putOnExit(name: string, record: LayoutRecord): void;
}

const path = (name: string) => `/api/layouts/${encodeURIComponent(name)}`;

function appHeaders(): Record<string, string> {
  const app = getAppInfo();
  return app ? { "X-App-Version": app.version, "X-App-Platform": app.platform } : {};
}

/** The real thing: the shared api helper where it can, the platform directly for the fire-and-forget save on exit. */
export const layoutApi: LayoutApi = {
  list: async () => (await api.get<{ layouts: LayoutSummary[] }>("/api/layouts")).layouts,
  get: async (name) => {
    try {
      return await api.get<StoredLayout>(path(name));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  },
  put: (name, record) => api.put<LayoutSummary>(path(name), { version: LAYOUT_VERSION, body: record }),
  remove: async (name) => {
    try {
      await api.delete(path(name));
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return false;
      throw e;
    }
  },
  putOnExit: (name, record) => {
    try {
      void getPlatform()
        .server("PUT", path(name), JSON.stringify({ version: LAYOUT_VERSION, body: record }), { "Content-Type": "application/json", ...appHeaders() })
        .catch(() => undefined);
    } catch {
      // best effort
    }
  },
};
