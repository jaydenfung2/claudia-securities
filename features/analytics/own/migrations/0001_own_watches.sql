-- Feature OWN: smart-money institutional holder watch list.
CREATE TABLE IF NOT EXISTS own_watches (
  watch_id    TEXT PRIMARY KEY,
  holder_name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  cik         TEXT,
  note        TEXT,
  created_by  TEXT NOT NULL REFERENCES users (user_id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version     INTEGER NOT NULL DEFAULT 1
);
