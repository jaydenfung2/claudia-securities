CREATE TABLE IF NOT EXISTS risk_limits (
  limit_id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  metric TEXT NOT NULL CHECK (metric IN ('max_weight_pct','var_95_pct','max_drawdown_pct','gross_exposure_pct','days_to_liquidate')),
  threshold REAL NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('warn','breach')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  note TEXT,
  created_by TEXT NOT NULL REFERENCES users (user_id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version INTEGER NOT NULL DEFAULT 1
);
