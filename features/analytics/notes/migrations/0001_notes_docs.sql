-- Feature NOTES: shared markdown documents with folders, tags, multi-ticker chips, pinning, and soft-archiving.
CREATE TABLE IF NOT EXISTS notes_docs (
  note_id      TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  body         TEXT NOT NULL DEFAULT '',
  folder       TEXT NOT NULL DEFAULT 'desk' CHECK (folder IN ('desk','research','ic','meeting','scratch')),
  tags_json    TEXT NOT NULL DEFAULT '[]',
  symbols_json TEXT NOT NULL DEFAULT '[]',
  pinned       INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
  archived_at  TEXT,
  created_by   TEXT NOT NULL,
  updated_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  version      INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_notes_docs_list ON notes_docs (archived_at, pinned DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_notes_docs_folder ON notes_docs (folder);
