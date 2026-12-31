-- Rebuild risk_limits with expanded metric CHECK constraint (preserving all existing rows and columns).
-- Adds actual realised performance limits and portfolio structure / factor limits.
PRAGMA foreign_keys = OFF;

CREATE TABLE risk_limits_new (
  limit_id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  metric TEXT NOT NULL CHECK (metric IN (
    'max_weight_pct',
    'var_95_pct',
    'max_drawdown_pct',
    'gross_exposure_pct',
    'days_to_liquidate',
    'actual_drawdown_pct',
    'actual_max_drawdown_pct',
    'actual_vol_pct',
    'min_sharpe',
    'min_alpha_pct',
    'net_exposure_abs_pct',
    'short_exposure_pct',
    'top5_concentration_pct',
    'min_cash_pct',
    'market_beta_abs'
  )),
  threshold REAL NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('warn','breach')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  note TEXT,
  created_by TEXT NOT NULL REFERENCES users (user_id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version INTEGER NOT NULL DEFAULT 1
);

INSERT INTO risk_limits_new (limit_id, name, metric, threshold, severity, active, note, created_by, created_at, version)
SELECT limit_id, name, metric, threshold, severity, active, note, created_by, created_at, version
FROM risk_limits;

DROP TABLE risk_limits;
ALTER TABLE risk_limits_new RENAME TO risk_limits;

PRAGMA foreign_keys = ON;
