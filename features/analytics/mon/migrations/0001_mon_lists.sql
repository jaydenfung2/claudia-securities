-- Feature MON: shared and personal watchlists.
CREATE TABLE IF NOT EXISTS mon_lists (
  list_id      TEXT PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  symbols_json TEXT NOT NULL,
  is_shared    INTEGER NOT NULL DEFAULT 1 CHECK (is_shared IN (0, 1)),
  note         TEXT,
  created_by   TEXT NOT NULL REFERENCES users (user_id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version      INTEGER NOT NULL DEFAULT 1
);
