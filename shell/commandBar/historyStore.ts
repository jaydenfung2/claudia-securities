export const HISTORY_LIMIT = 200;

/** Where command history lives. localStorage now, KV later (doc 02). */
export interface HistoryStore {
  load(): string[];
  save(history: string[]): void;
}

const KEY = "pm.commandHistory";

export const localHistoryStore: HistoryStore = {
  load() {
    try {
      const raw = localStorage.getItem(KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string").slice(-HISTORY_LIMIT) : [];
    } catch {
      return [];
    }
  },
  save(history) {
    try {
      localStorage.setItem(KEY, JSON.stringify(history.slice(-HISTORY_LIMIT)));
    } catch {
      // Storage full or blocked: history is a convenience, so ignore.
    }
  },
};

/** Oldest first. Skips a repeat of the last entry and keeps the newest 200. */
export function pushHistory(history: string[], command: string): string[] {
  const c = command.trim();
  if (c === "" || history[history.length - 1] === c) return history;
  return [...history, c].slice(-HISTORY_LIMIT);
}
