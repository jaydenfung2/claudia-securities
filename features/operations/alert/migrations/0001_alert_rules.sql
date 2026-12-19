-- Feature ALERT: price, valuation, filing, and portfolio risk alert rules and event log.
CREATE TABLE IF NOT EXISTS alert_rules (
  rule_id       TEXT PRIMARY KEY,
  symbol        TEXT,
  kind          TEXT NOT NULL CHECK (kind IN ('price_above','price_below','pct_move_abs','high_52w','low_52w','weight_above','drawdown_below','new_filing')),
  threshold     REAL NOT NULL,
  cooldown_mins INTEGER NOT NULL DEFAULT 60,
  active        INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  note          TEXT,
  created_by    TEXT NOT NULL REFERENCES users (user_id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version       INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS alert_events (
  event_id        TEXT PRIMARY KEY,
  rule_id         TEXT REFERENCES alert_rules (rule_id) ON DELETE SET NULL,
  symbol          TEXT,
  message         TEXT NOT NULL,
  triggered_value REAL,
  triggered_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  acked           INTEGER NOT NULL DEFAULT 0 CHECK (acked IN (0, 1)),
  acked_by        TEXT REFERENCES users (user_id),
  acked_at        TEXT
);
