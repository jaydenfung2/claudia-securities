import { create } from "zustand";
import { api } from "@shared/api/client";
import { errorText } from "@shared/api/errorText";
import { hasIndexedDb, kvGet, kvSet } from "@shared/local/db";

export interface Bookmark {
  name: string;
  commandText: string;
  label: string | null;
  updatedAt: string;
}

export const BOOKMARKS_KV_KEY = "bookmarks:list";

interface BookmarksState {
  bookmarks: Bookmark[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
  loadBookmarks: () => Promise<Bookmark[]>;
  saveBookmark: (name: string, commandText: string, label?: string | null) => Promise<Bookmark>;
  deleteBookmark: (name: string) => Promise<boolean>;
  findBookmark: (name: string) => Bookmark | undefined;
  aliasMap: () => Record<string, string>;
  reset: () => void;
}

async function readCache(): Promise<Bookmark[] | null> {
  if (!hasIndexedDb()) return null;
  try {
    const cached = await kvGet<Bookmark[]>(BOOKMARKS_KV_KEY);
    return Array.isArray(cached) ? cached : null;
  } catch {
    return null;
  }
}

async function writeCache(bookmarks: Bookmark[]): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    await kvSet(BOOKMARKS_KV_KEY, bookmarks);
  } catch {
    // Cache is best-effort for offline reads.
  }
}

function sortBookmarks(list: Bookmark[]): Bookmark[] {
  return [...list].sort((a, b) => a.name.localeCompare(b.name));
}

export const useBookmarksStore = create<BookmarksState>()((set, get) => ({
  bookmarks: [],
  loaded: false,
  loading: false,
  error: null,

  loadBookmarks: async () => {
    set({ loading: true, error: null });
    const cached = await readCache();
    if (cached && !get().loaded) {
      set({ bookmarks: sortBookmarks(cached), loaded: true });
    }
    try {
      const res = await api.get<{ bookmarks: Bookmark[] }>("/api/bookmarks");
      const list = Array.isArray(res?.bookmarks) ? sortBookmarks(res.bookmarks) : [];
      set({ bookmarks: list, loaded: true, loading: false, error: null });
      await writeCache(list);
      return list;
    } catch (e) {
      // Offline / not mounted yet: keep cached bookmarks usable in read-only mode.
      set({ loading: false, loaded: true, error: errorText(e) });
      return get().bookmarks;
    }
  },

  saveBookmark: async (rawName, rawCommand, label = null) => {
    const name = rawName.trim().toUpperCase();
    const commandText = rawCommand.trim();
    const existing = get().bookmarks.find((b) => b.name === name);
    const saved = await api.put<Bookmark>(`/api/bookmarks/${encodeURIComponent(name)}`, {
      commandText,
      label: label ?? null,
      ...(existing?.updatedAt ? { updatedAt: existing.updatedAt } : {}),
    });
    const next = sortBookmarks([...get().bookmarks.filter((b) => b.name !== saved.name), saved]);
    set({ bookmarks: next, loaded: true, error: null });
    await writeCache(next);
    return saved;
  },

  deleteBookmark: async (rawName) => {
    const name = rawName.trim().toUpperCase();
    const existing = get().bookmarks.find((b) => b.name === name);
    if (!existing) return false;
    await api.delete(`/api/bookmarks/${encodeURIComponent(name)}`);
    const next = get().bookmarks.filter((b) => b.name !== name);
    set({ bookmarks: next, loaded: true, error: null });
    await writeCache(next);
    return true;
  },

  findBookmark: (rawName) => {
    const name = rawName.trim().toUpperCase();
    return get().bookmarks.find((b) => b.name === name);
  },

  aliasMap: () => {
    const map: Record<string, string> = {};
    for (const b of get().bookmarks) map[b.name] = b.commandText;
    return map;
  },

  reset: () => set({ bookmarks: [], loaded: false, loading: false, error: null }),
}));
