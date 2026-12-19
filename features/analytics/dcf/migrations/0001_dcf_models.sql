-- Feature DCF: shared team discounted cash flow models.
CREATE TABLE IF NOT EXISTS dcf_models (
  model_id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  name TEXT NOT NULL,
  assumptions_json TEXT NOT NULL,
  note TEXT,
  created_by TEXT NOT NULL REFERENCES users (user_id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version INTEGER NOT NULL DEFAULT 1
);
