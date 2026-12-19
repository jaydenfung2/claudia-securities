CREATE TABLE IF NOT EXISTS ern_notes (
  note_id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  fiscal_period TEXT NOT NULL,
  stance TEXT NOT NULL,
  note TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users (user_id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version INTEGER NOT NULL DEFAULT 1
);
