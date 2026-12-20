-- Per-user command bookmarks & personal aliases for GO (user-scoped like user_layouts).
CREATE TABLE IF NOT EXISTS user_bookmarks (
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  command_text TEXT NOT NULL,
  label TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, name)
);
