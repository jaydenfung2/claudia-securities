import { create } from "zustand";

interface FeedbackState {
  message: string;
  kind: "notice" | "error";
  /** Bumped on every message so repeated identical lines still re-announce. */
  seq: number;
  notice: (message: string) => void;
  error: (message: string) => void;
  clear: () => void;
}

/** One-line feedback shown beside the command bar. */
export const useFeedbackStore = create<FeedbackState>()((set, get) => ({
  message: "",
  kind: "notice",
  seq: 0,
  notice: (message) => set({ message, kind: "notice", seq: get().seq + 1 }),
  error: (message) => set({ message, kind: "error", seq: get().seq + 1 }),
  clear: () => set({ message: "", kind: "notice" }),
}));
