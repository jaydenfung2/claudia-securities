-- Feature OPTS: shared multi-leg option structures and hedging ideas.
CREATE TABLE opts_strategies (
  strategy_id TEXT PRIMARY KEY,
  ticker      TEXT NOT NULL,
  name        TEXT NOT NULL,
  spot        REAL NOT NULL,
  expiry      TEXT,
  legs_json   TEXT NOT NULL,
  note        TEXT,
  created_by  TEXT NOT NULL REFERENCES users (user_id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version     INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX idx_opts_strategies_ticker ON opts_strategies (ticker);
