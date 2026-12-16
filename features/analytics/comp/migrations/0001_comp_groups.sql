-- Feature COMP: shared team comparable peer groups.
CREATE TABLE comp_groups (
  group_id      TEXT PRIMARY KEY,
  name          TEXT NOT NULL UNIQUE COLLATE NOCASE,
  anchor_ticker TEXT,
  symbols_json  TEXT NOT NULL,
  note          TEXT,
  created_by    TEXT NOT NULL REFERENCES users (user_id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version       INTEGER NOT NULL DEFAULT 1
);
