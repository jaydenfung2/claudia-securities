import type {
  NoteDoc,
  RawErnNote,
  RawMacroNote,
  RawNewsPin,
  RawThesisMemo,
  UnifiedNote,
  UnifiedNoteSource,
} from "./types";

export const SCRATCH_KV_KEY = "notes:scratch";

export function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string");
  } catch {
    return [];
  }
}

export function normalizeTags(input: string | readonly string[]): string[] {
  const raw = typeof input === "string" ? input.split(/[,\n]+/) : input;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = item.trim().replace(/^#+/, "").toLowerCase().slice(0, 40);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 25) break;
  }
  return out;
}

export function normalizeSymbols(input: string | readonly string[]): string[] {
  const raw = typeof input === "string" ? input.split(/[,\s]+/) : input;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = item.trim().toUpperCase().slice(0, 20);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 25) break;
  }
  return out;
}

export function isSafeHttpUrl(raw: string): boolean {
  return /^https?:\/\//i.test(raw.trim());
}

export function countCharsAndWords(text: string): { chars: number; words: number } {
  const trimmed = text.trim();
  return {
    chars: text.length,
    words: trimmed ? trimmed.split(/\s+/).length : 0,
  };
}

export function snippet(text: string, maxLen = 220): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= maxLen) return flat;
  return `${flat.slice(0, maxLen - 1).trimEnd()}…`;
}

export interface UnifiedFeedInput {
  notesDocs?: readonly NoteDoc[];
  thesisMemos?: readonly RawThesisMemo[];
  ernNotes?: readonly RawErnNote[];
  macroNotes?: readonly RawMacroNote[];
  newsPins?: readonly RawNewsPin[];
}

export function normalizeUnifiedNotes(input: UnifiedFeedInput): UnifiedNote[] {
  const out: UnifiedNote[] = [];

  for (const n of input.notesDocs ?? []) {
    out.push({
      uid: `NOTES:${n.noteId}`,
      source: "NOTES",
      id: n.noteId,
      title: n.title || "Untitled note",
      preview: snippet(n.body),
      symbols: n.symbols,
      author: n.updatedBy || n.createdBy,
      timestamp: n.updatedAt || n.createdAt,
      badge: n.archivedAt ? `${n.folder.toUpperCase()} · ARCHIVED` : n.folder.toUpperCase(),
      command: "NOTES",
      subpage: "",
      ticker: n.symbols[0] ?? null,
      options: { folder: n.folder },
    });
  }

  for (const m of input.thesisMemos ?? []) {
    const body = m.variantPerception || m.baseCase || m.bullCase || m.keyRisks || m.bearCase || m.killCriteria;
    out.push({
      uid: `THESIS:${m.memoId}`,
      source: "THESIS",
      id: m.memoId,
      title: `${m.symbol} ${m.stance.toUpperCase()} memo (${m.conviction}/5)`,
      preview: snippet(body),
      symbols: m.symbol ? [m.symbol.toUpperCase()] : [],
      author: m.createdBy,
      timestamp: m.createdAt,
      badge: `${m.stance.toUpperCase()} · ${m.conviction}/5`,
      command: "THESIS",
      subpage: "",
      ticker: m.symbol ? m.symbol.toUpperCase() : null,
      options: {},
    });
  }

  for (const e of input.ernNotes ?? []) {
    out.push({
      uid: `ERN:${e.noteId}`,
      source: "ERN",
      id: e.noteId,
      title: `${e.symbol} ${e.fiscalPeriod} earnings note`,
      preview: snippet(e.note),
      symbols: e.symbol ? [e.symbol.toUpperCase()] : [],
      author: e.createdBy,
      timestamp: e.createdAt,
      badge: e.stance.toUpperCase(),
      command: "ERN",
      subpage: "NOTES",
      ticker: e.symbol ? e.symbol.toUpperCase() : null,
      options: {},
    });
  }

  for (const m of input.macroNotes ?? []) {
    out.push({
      uid: `MACRO:${m.noteId}`,
      source: "MACRO",
      id: m.noteId,
      title: m.title,
      preview: snippet(m.body),
      symbols: [],
      author: m.createdBy,
      timestamp: m.createdAt,
      badge: m.regime.replace(/_/g, " ").toUpperCase(),
      command: "MACRO",
      subpage: "NOTES",
      ticker: null,
      options: {},
    });
  }

  for (const p of input.newsPins ?? []) {
    const sym = p.ticker ? p.ticker.toUpperCase() : null;
    out.push({
      uid: `NEWS:${p.pinId}`,
      source: "NEWS",
      id: p.pinId,
      title: p.title,
      preview: snippet(p.note ?? p.source),
      symbols: sym ? [sym] : [],
      author: p.createdBy,
      timestamp: p.createdAt,
      badge: `${p.sentiment.toUpperCase()} · ${p.source}`,
      command: "NEWS",
      subpage: "PINS",
      ticker: sym,
      options: {},
      url: p.url,
    });
  }

  out.sort((a, b) => {
    const ta = Date.parse(a.timestamp);
    const tb = Date.parse(b.timestamp);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
    return b.timestamp.localeCompare(a.timestamp);
  });

  return out;
}

export interface UnifiedNoteFilter {
  source?: UnifiedNoteSource | "ALL";
  symbol?: string;
  author?: string;
  q?: string;
}

export function filterUnifiedNotes(items: readonly UnifiedNote[], filter: UnifiedNoteFilter): UnifiedNote[] {
  const source = filter.source ?? "ALL";
  const symbol = (filter.symbol ?? "").trim().toUpperCase();
  const author = (filter.author ?? "").trim().toLowerCase();
  const q = (filter.q ?? "").trim().toLowerCase();

  return items.filter((item) => {
    if (source !== "ALL" && item.source !== source) return false;
    if (symbol && !item.symbols.some((s) => s.toUpperCase() === symbol)) return false;
    if (author && !item.author.toLowerCase().includes(author)) return false;
    if (q) {
      const hay = `${item.title}\n${item.preview}\n${item.symbols.join(" ")}\n${item.author}\n${item.badge}\n${item.source}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function matchesNoteQuery(doc: NoteDoc, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  const hay = `${doc.title}\n${doc.body}\n${doc.folder}\n${doc.tags.join(" ")}\n${doc.symbols.join(" ")}\n${doc.createdBy}\n${doc.updatedBy}`.toLowerCase();
  return hay.includes(needle);
}
