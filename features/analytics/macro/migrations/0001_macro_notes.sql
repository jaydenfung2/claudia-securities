-- Feature MACRO: shared team macro regime & positioning notes.
CREATE TABLE macro_notes (
  note_id    TEXT PRIMARY KEY,
  regime     TEXT NOT NULL DEFAULT 'rates' CHECK (regime IN ('risk_on', 'risk_off', 'inflation', 'recession', 'rates', 'fx')),
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users (user_id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version    INTEGER NOT NULL DEFAULT 1
);
