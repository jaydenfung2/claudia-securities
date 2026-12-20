import { create } from "zustand";

export interface FeedbackEntry {
  id: number;
  message: string;
  kind: "notice" | "error";
  at: string;
}

export interface FeedbackToast extends FeedbackEntry {
  fading?: boolean;
}

export const MAX_TOASTS = 3;
export const MAX_FEEDBACK_HISTORY = 30;

interface FeedbackState {
  message: string;
  kind: "notice" | "error";
  /** Bumped on every message so repeated identical lines still re-announce. */
  seq: number;
  /** Recent non-blocking toast notifications (max 3 visible). */
  toasts: FeedbackToast[];
  /** Recent feedback log for the StatusLine popover. */
  history: FeedbackEntry[];
  notice: (message: string) => void;
  error: (message: string) => void;
  dismissToast: (id: number) => void;
  clearHistory: () => void;
  clear: () => void;
}

/** One-line feedback shown beside the command bar, plus toast stack and recent log. */
export const useFeedbackStore = create<FeedbackState>()((set, get) => {
  const push = (message: string, kind: "notice" | "error") => {
    const id = get().seq + 1;
    const entry: FeedbackEntry = { id, message, kind, at: new Date().toISOString() };
    const toasts = [...get().toasts, entry].slice(-MAX_TOASTS);
    const history = [entry, ...get().history].slice(0, MAX_FEEDBACK_HISTORY);
    set({ message, kind, seq: id, toasts, history });
  };

  return {
    message: "",
    kind: "notice",
    seq: 0,
    toasts: [],
    history: [],
    notice: (message) => push(message, "notice"),
    error: (message) => push(message, "error"),
    dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
    clearHistory: () => set({ history: [] }),
    clear: () => set({ message: "", kind: "notice" }),
  };
});
