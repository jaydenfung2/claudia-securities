import { create } from "zustand";
import { getPlatform } from "../platform";

/** How often to check whether the server is back while offline. */
export const RECONNECT_POLL_MS = 15_000;

interface ConnectivityState {
  online: boolean;
  /** ISO UTC time of the last answer from the server. */
  lastOnlineAt: string;
  /** Goes up each time the connection comes back, so data hooks refetch. */
  reconnects: number;
  markOffline: () => void;
  /** Call on any response from the server, even an error status. */
  markOnline: () => void;
}

let timer: ReturnType<typeof setInterval> | null = null;

async function probe(): Promise<void> {
  try {
    // Any answer at all (even 401) means the network is back.
    await getPlatform().server("GET", "/api/health");
    useConnectivityStore.getState().markOnline();
  } catch {
    // Still offline. Try again on the next tick.
  }
}

function startPolling(): void {
  if (timer !== null) return;
  timer = setInterval(() => void probe(), RECONNECT_POLL_MS);
}

function stopPolling(): void {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}

export const useConnectivityStore = create<ConnectivityState>((set, get) => ({
  online: true,
  lastOnlineAt: new Date().toISOString(),
  reconnects: 0,
  markOffline: () => {
    if (get().online) set({ online: false });
    startPolling();
  },
  markOnline: () => {
    stopPolling();
    const s = get();
    set({ online: true, lastOnlineAt: new Date().toISOString(), reconnects: s.online ? s.reconnects : s.reconnects + 1 });
  },
}));

if (typeof window !== "undefined") {
  window.addEventListener("offline", () => useConnectivityStore.getState().markOffline());
  window.addEventListener("online", () => {
    if (!useConnectivityStore.getState().online) void probe();
  });
}
