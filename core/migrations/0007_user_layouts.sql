-- Core: per-user window layouts. Times are ISO 8601 UTC text.
-- name is UPPERCASE A-Z/0-9 (1 to 20 chars) for a saved layout, or '_current' for the autosaved one.
-- version is the client's layout schema version; body is the layout JSON (the API caps it at 64 KB).

CREATE TABLE user_layouts (
  user_id    TEXT NOT NULL REFERENCES users (user_id),
  name       TEXT NOT NULL,
  version    INTEGER NOT NULL,
  body       TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, name)
);
