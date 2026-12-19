-- Feature EQS: shared team multi-factor equity screens.
CREATE TABLE IF NOT EXISTS eqs_screens (
  screen_id    TEXT PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  rules_json   TEXT NOT NULL,
  weights_json TEXT,
  note         TEXT,
  created_by   TEXT NOT NULL REFERENCES users (user_id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version      INTEGER NOT NULL DEFAULT 1
);
