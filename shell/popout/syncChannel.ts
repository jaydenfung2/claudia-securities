import type { ThemeName } from "@shared/theme";
import { themes } from "@shared/theme";
import type { LinkGroup, WindowContent, WindowState } from "@shell/windows/windowTypes";

export const SYNC_CHANNEL_NAME = "claudia-terminal-sync";
export const TAURI_SYNC_EVENT = "claudia://terminal-sync";

export type SyncMessage =
  | { type: "ticker-change"; linkGroup: LinkGroup; ticker: string; msgId: string }
  | { type: "theme-change"; theme: ThemeName; msgId: string }
  | { type: "dock-back"; window: WindowState; msgId: string }
  | { type: "popout-closed"; label: string; msgId: string };

type SyncPayload =
  | { type: "ticker-change"; linkGroup: LinkGroup; ticker: string }
  | { type: "theme-change"; theme: ThemeName }
  | { type: "dock-back"; window: WindowState }
  | { type: "popout-closed"; label: string };

interface TauriInternalsLike {
  invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

interface TauriEventLike {
  emit?: (event: string, payload?: unknown) => Promise<void>;
  listen?: (event: string, handler: (event: { payload: unknown }) => void) => Promise<() => void>;
}

interface TauriLike {
  core?: { invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> };
  event?: TauriEventLike;
}

function getTauri(): TauriLike | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { __TAURI__?: TauriLike }).__TAURI__;
}

function getTauriInternals(): TauriInternalsLike | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { __TAURI_INTERNALS__?: TauriInternalsLike }).__TAURI_INTERNALS__;
}

function isTauriEnv(): boolean {
  return Boolean(getTauri()?.core?.invoke || getTauriInternals()?.invoke);
}

let msgSeq = 0;
function nextMsgId(): string {
  return `${Date.now().toString(36)}-${++msgSeq}-${Math.random().toString(36).slice(2, 8)}`;
}

const SEEN_LIMIT = 128;
const seenIds = new Set<string>();
const seenOrder: string[] = [];

function markSeen(id: string): boolean {
  if (seenIds.has(id)) return false;
  seenIds.add(id);
  seenOrder.push(id);
  if (seenOrder.length > SEEN_LIMIT) {
    const oldest = seenOrder.shift();
    if (oldest) seenIds.delete(oldest);
  }
  return true;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isStrOrNull = (x: unknown): x is string | null => x === null || typeof x === "string";

function isWindowContent(x: unknown): x is WindowContent {
  if (!isObj(x)) return false;
  switch (x.kind) {
    case "open":
      return (
        typeof x.command === "string" &&
        typeof x.subpage === "string" &&
        isObj(x.options) &&
        Object.values(x.options).every((v) => typeof v === "string")
      );
    case "menu":
      return isStrOrNull(x.command) && (x.group === undefined || typeof x.group === "string");
    case "go":
      return true;
    case "help":
      return isStrOrNull(x.command);
    case "search":
      return typeof x.text === "string";
    case "layouts":
      return true;
    default:
      return false;
  }
}

export function isWindowState(x: unknown): x is WindowState {
  return (
    isObj(x) &&
    typeof x.id === "string" &&
    x.id !== "" &&
    isWindowContent(x.content) &&
    isStrOrNull(x.ticker) &&
    typeof x.takesTicker === "boolean" &&
    typeof x.linkGroup === "number" &&
    [0, 1, 2, 3, 4].includes(x.linkGroup)
  );
}

function isSyncMessage(x: unknown): x is SyncMessage {
  if (!isObj(x) || typeof x.msgId !== "string" || typeof x.type !== "string") return false;
  switch (x.type) {
    case "ticker-change":
      return typeof x.linkGroup === "number" && [0, 1, 2, 3, 4].includes(x.linkGroup) && typeof x.ticker === "string";
    case "theme-change":
      return typeof x.theme === "string" && Object.hasOwn(themes, x.theme);
    case "dock-back":
      return isWindowState(x.window);
    case "popout-closed":
      return typeof x.label === "string";
    default:
      return false;
  }
}

let sharedChannel: BroadcastChannel | null = null;
function getBroadcastChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  if (!sharedChannel) {
    try {
      sharedChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return sharedChannel;
}

function publish(payload: SyncPayload): void {
  const msg: SyncMessage = { ...payload, msgId: nextMsgId() };
  markSeen(msg.msgId);
  try {
    getBroadcastChannel()?.postMessage(msg);
  } catch {
    // Ignore closed/unavailable BroadcastChannel.
  }
  // When running inside Tauri 2, also broadcast over native window events (needed for WKWebView isolation).
  if (isTauriEnv()) {
    const emit = getTauri()?.event?.emit;
    if (emit) {
      void emit(TAURI_SYNC_EVENT, msg).catch(() => {});
    }
  }
}

export function broadcastTicker(linkGroup: LinkGroup, ticker: string): void {
  if (linkGroup === 0 || !ticker) return;
  publish({ type: "ticker-change", linkGroup, ticker });
}

export function broadcastTheme(theme: ThemeName): void {
  publish({ type: "theme-change", theme });
}

export function broadcastDockBack(win: WindowState): void {
  publish({ type: "dock-back", window: win });
}

export function broadcastPopoutClosed(label: string): void {
  publish({ type: "popout-closed", label });
}

export function subscribeSync(handler: (msg: SyncMessage) => void): () => void {
  const dispatch = (raw: unknown) => {
    if (!isSyncMessage(raw)) return;
    if (!markSeen(raw.msgId)) return;
    handler(raw);
  };

  let bc: BroadcastChannel | null = null;
  const onBc = (e: MessageEvent<unknown>) => dispatch(e.data);
  if (typeof BroadcastChannel !== "undefined") {
    try {
      bc = new BroadcastChannel(SYNC_CHANNEL_NAME);
      bc.addEventListener("message", onBc);
    } catch {
      bc = null;
    }
  }

  let disposed = false;
  let unlistenTauri: (() => void) | null = null;
  if (isTauriEnv()) {
    const listen = getTauri()?.event?.listen;
    if (listen) {
      void listen(TAURI_SYNC_EVENT, (ev) => dispatch(ev.payload))
        .then((fn) => {
          if (disposed) fn();
          else unlistenTauri = fn;
        })
        .catch(() => {});
    }
  }

  return () => {
    disposed = true;
    if (bc) {
      bc.removeEventListener("message", onBc);
      bc.close();
    }
    unlistenTauri?.();
  };
}

export function popoutTitle(win: WindowState): string {
  const c = win.content;
  switch (c.kind) {
    case "open":
      return [c.command, win.ticker, c.subpage].filter(Boolean).join(" ");
    case "menu":
      return [c.command ?? "MENU", win.ticker, c.command ? "MENU" : c.group].filter(Boolean).join(" ");
    case "go":
      return "GO";
    case "help":
      return ["HELP", c.command].filter(Boolean).join(" ");
    case "search":
      return ["SEARCH", c.text].filter(Boolean).join(" ");
    case "layouts":
      return "LAYOUT";
  }
}

export function makePopoutLabel(windowId: string): string {
  const safe = windowId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || "win";
  const stamp = Date.now().toString(36);
  return `popout-${safe}-${stamp}`.slice(0, 64);
}

export function encodePopoutPath(win: WindowState, label?: string, theme?: ThemeName): string {
  const params = new URLSearchParams();
  params.set("w", JSON.stringify(win));
  if (label) params.set("label", label);
  if (theme) params.set("theme", theme);
  return `/popout/?${params.toString()}`;
}

export function isPopoutLocation(loc: Pick<Location, "pathname"> = window.location): boolean {
  return loc.pathname.startsWith("/popout/");
}

export interface PopoutParams {
  window: WindowState;
  label: string | null;
  theme: ThemeName | null;
}

export function parsePopoutParams(loc: Pick<Location, "pathname" | "search"> = window.location): PopoutParams | null {
  if (!isPopoutLocation(loc)) return null;
  const params = new URLSearchParams(loc.search);
  const raw = params.get("w");
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isWindowState(parsed)) return null;
  const rawTheme = params.get("theme");
  const theme = rawTheme && Object.hasOwn(themes, rawTheme) ? (rawTheme as ThemeName) : null;
  return {
    window: parsed,
    label: params.get("label"),
    theme,
  };
}

/**
 * Opens a window in a real Tauri 2 OS WebviewWindow when running in the desktop app,
 * or falls back to `window.open` in browser dev. Returns true if the pop-out opened.
 */
export async function popOutWindow(
  win: WindowState,
  opts?: { theme?: ThemeName; onPoppedOut?: () => void },
): Promise<boolean> {
  const label = makePopoutLabel(win.id);
  const title = popoutTitle(win) || "Claudia Securities";
  const path = encodePopoutPath(win, label, opts?.theme);

  const invoke = getTauri()?.core?.invoke ?? getTauriInternals()?.invoke;
  if (invoke) {
    try {
      await invoke("open_popout_window", { label, title, path, width: 920, height: 640 });
      opts?.onPoppedOut?.();
      return true;
    } catch {
      return false;
    }
  }

  try {
    const child = window.open(path, label, "popup=yes,width=920,height=640");
    if (!child) return false;
    opts?.onPoppedOut?.();
    return true;
  } catch {
    return false;
  }
}

/** Reset internal dedupe cache (tests only). */
export function _resetSyncForTests(): void {
  seenIds.clear();
  seenOrder.length = 0;
  if (sharedChannel) {
    sharedChannel.close();
    sharedChannel = null;
  }
}
