export const NOTE_FOLDERS = ["desk", "research", "ic", "meeting", "scratch"] as const;
export type NoteFolder = (typeof NOTE_FOLDERS)[number];

export const FOLDER_LABELS: Record<NoteFolder, string> = {
  desk: "Desk",
  research: "Research",
  ic: "IC",
  meeting: "Meeting",
  scratch: "Scratch",
};

export interface NoteDoc {
  noteId: string;
  title: string;
  body: string;
  folder: NoteFolder;
  tags: string[];
  symbols: string[];
  pinned: boolean;
  archivedAt: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export const UNIFIED_NOTE_SOURCES = ["NOTES", "THESIS", "ERN", "MACRO", "NEWS"] as const;
export type UnifiedNoteSource = (typeof UNIFIED_NOTE_SOURCES)[number];

export interface UnifiedNote {
  uid: string;
  source: UnifiedNoteSource;
  id: string;
  title: string;
  preview: string;
  symbols: string[];
  author: string;
  timestamp: string;
  badge: string;
  command: UnifiedNoteSource;
  subpage: string;
  ticker: string | null;
  options: Record<string, string>;
  url?: string | null;
}

export interface RawThesisMemo {
  memoId: string;
  symbol: string;
  stance: string;
  conviction: number;
  targetPrice: number | null;
  bullCase: string;
  baseCase: string;
  bearCase: string;
  variantPerception: string;
  keyRisks: string;
  killCriteria: string;
  createdBy: string;
  createdAt: string;
  version: number;
}

export interface RawErnNote {
  noteId: string;
  symbol: string;
  fiscalPeriod: string;
  stance: string;
  note: string;
  createdBy: string;
  createdAt: string;
  version: number;
}

export interface RawMacroNote {
  noteId: string;
  regime: string;
  title: string;
  body: string;
  createdBy: string;
  createdAt: string;
  version: number;
}

export interface RawNewsPin {
  pinId: string;
  ticker: string | null;
  title: string;
  url: string | null;
  source: string;
  publishedAt: string | null;
  sentiment: string;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

export interface ScratchState {
  title: string;
  body: string;
  updatedAt: string | null;
}
