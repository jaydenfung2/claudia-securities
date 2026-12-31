export type DataCheckKind = "probe" | "sync" | "quotes" | "cache" | "recon";
export type DataCheckOutcome = "ok" | "warn" | "error";

export interface DataCheckLogEntry {
  id: string;
  checkedAt: string;
  kind: DataCheckKind;
  outcome: DataCheckOutcome;
  summary: string;
  details: string | null;
  durationMs: number | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const DATA_CHECK_LOG_KEY = "claudia:data-health-logs:v1";
export const DATA_CHECK_LOG_LIMIT = 100;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadCheckLogs(storage: StorageLike | null = defaultStorage()): DataCheckLogEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(DATA_CHECK_LOG_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is DataCheckLogEntry => {
      if (!item || typeof item !== "object") return false;
      const e = item as Record<string, unknown>;
      return (
        typeof e["id"] === "string" &&
        typeof e["checkedAt"] === "string" &&
        typeof e["kind"] === "string" &&
        typeof e["outcome"] === "string" &&
        typeof e["summary"] === "string"
      );
    });
  } catch {
    return [];
  }
}

export function appendCheckLog(
  input: Omit<DataCheckLogEntry, "id" | "checkedAt"> & { checkedAt?: string },
  storage: StorageLike | null = defaultStorage(),
): DataCheckLogEntry[] {
  const checkedAt = input.checkedAt ?? new Date().toISOString();
  const id = `chk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const entry: DataCheckLogEntry = {
    id,
    checkedAt,
    kind: input.kind,
    outcome: input.outcome,
    summary: input.summary,
    details: input.details ?? null,
    durationMs: input.durationMs ?? null,
  };
  const next = [entry, ...loadCheckLogs(storage)].slice(0, DATA_CHECK_LOG_LIMIT);
  if (storage) {
    try {
      storage.setItem(DATA_CHECK_LOG_KEY, JSON.stringify(next));
    } catch {
      // Best-effort local storage (e.g. private mode or quota exceeded).
    }
  }
  return next;
}

export function clearCheckLogs(storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(DATA_CHECK_LOG_KEY);
  } catch {
    // Best-effort local cleanup.
  }
}
