CREATE TABLE IF NOT EXISTS meet_items (
  id TEXT PRIMARY KEY,
  meeting_date TEXT NOT NULL,
  symbol TEXT,
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'suggested' CHECK(status IN ('suggested','approved','deferred','declined','escalated','cancelled')),
  created_by TEXT NOT NULL REFERENCES users(user_id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  decision TEXT NOT NULL DEFAULT '',
  decided_by TEXT REFERENCES users(user_id),
  decided_at TEXT,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_meet_items_date ON meet_items(meeting_date DESC, created_at);
