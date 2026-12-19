-- Feature REBAL: shared portfolio rebalance target models.
CREATE TABLE IF NOT EXISTS rebal_models (
  model_id        TEXT PRIMARY KEY,
  name            TEXT NOT NULL UNIQUE COLLATE NOCASE,
  weights_json    TEXT NOT NULL,
  cash_target_pct REAL NOT NULL DEFAULT 0,
  note            TEXT,
  created_by      TEXT NOT NULL REFERENCES users (user_id),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version         INTEGER NOT NULL DEFAULT 1
);
