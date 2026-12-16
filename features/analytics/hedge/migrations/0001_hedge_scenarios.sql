-- Feature HEDGE: shared team hedge scenarios (beta ETF hedges, pairs, protective puts, collars).
CREATE TABLE hedge_scenarios (
  scenario_id  TEXT PRIMARY KEY,
  ticker       TEXT,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('beta_etf', 'pair', 'put', 'collar', 'put_spread')),
  hedge_symbol TEXT NOT NULL,
  notional     REAL NOT NULL,
  hedge_ratio  REAL NOT NULL,
  params_json  TEXT NOT NULL DEFAULT '{}',
  note         TEXT,
  created_by   TEXT NOT NULL REFERENCES users (user_id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version      INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX idx_hedge_scenarios_ticker ON hedge_scenarios (ticker);
