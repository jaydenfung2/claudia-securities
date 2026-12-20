-- Core migration 0010: expand roles (view < research < trade < pm < admin)
-- and add trade proposal / PM sign-off workflow columns & statuses.
-- Uses backup -> drop -> create -> reinsert -> drop backup so SQLite/D1's
-- deferred foreign-key counter resolves cleanly back to 0 on COMMIT.
PRAGMA defer_foreign_keys = ON;

-- 1. Rebuild users table to allow new roles.
CREATE TABLE _users_bak AS SELECT * FROM users;
DROP TABLE users;
CREATE TABLE users (
  user_id    TEXT PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  username   TEXT NOT NULL UNIQUE,
  initials   TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('view', 'research', 'trade', 'pm', 'admin')),
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version    INTEGER NOT NULL DEFAULT 1
);
INSERT INTO users (user_id, email, username, initials, role, active, created_at, version)
SELECT user_id, email, username, initials, role, active, created_at, version FROM _users_bak;
DROP TABLE _users_bak;

-- 2. Rebuild trades table to add 'proposed' / 'rejected' statuses and approval columns.
CREATE TABLE _trades_bak AS SELECT * FROM trades;
DROP TABLE trades;
CREATE TABLE trades (
  trade_id            TEXT PRIMARY KEY,
  portfolio_id        TEXT NOT NULL REFERENCES portfolios (portfolio_id),
  security_id         TEXT NOT NULL REFERENCES securities (security_id),
  side                TEXT NOT NULL CHECK (side IN ('buy', 'sell', 'short', 'cover')),
  quantity            TEXT NOT NULL,
  price               TEXT NOT NULL,
  fees                TEXT NOT NULL DEFAULT '0',
  trade_date          TEXT NOT NULL,
  settle_date         TEXT,
  status              TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('proposed', 'booked', 'rejected', 'cancelled', 'amended')),
  supersedes          TEXT REFERENCES trades (trade_id),
  note                TEXT,
  fx_rate             TEXT,
  settlement_currency TEXT,
  sizing_mode         TEXT,
  exec_price_source   TEXT,
  linked_trade_id     TEXT REFERENCES trades (trade_id),
  created_by          TEXT NOT NULL REFERENCES users (user_id),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  approved_by         TEXT REFERENCES users (user_id),
  approved_at         TEXT,
  rejected_by         TEXT REFERENCES users (user_id),
  rejected_at         TEXT,
  rejection_reason    TEXT,
  version             INTEGER NOT NULL DEFAULT 1
);
INSERT INTO trades (
  trade_id, portfolio_id, security_id, side, quantity, price, fees,
  trade_date, settle_date, status, supersedes, note,
  fx_rate, settlement_currency, sizing_mode, exec_price_source, linked_trade_id,
  created_by, created_at, approved_by, approved_at, rejected_by, rejected_at, rejection_reason, version
)
SELECT
  trade_id, portfolio_id, security_id, side, quantity, price, fees,
  trade_date, settle_date, status, supersedes, note,
  fx_rate, settlement_currency, sizing_mode, exec_price_source, linked_trade_id,
  created_by, created_at,
  CASE WHEN status = 'booked' THEN created_by ELSE NULL END,
  CASE WHEN status = 'booked' THEN created_at ELSE NULL END,
  NULL, NULL, NULL,
  version
FROM _trades_bak;
DROP TABLE _trades_bak;

CREATE INDEX idx_trades_portfolio_date ON trades (portfolio_id, trade_date DESC, created_at DESC, trade_id DESC);
CREATE INDEX idx_trades_portfolio_security ON trades (portfolio_id, security_id);
CREATE INDEX idx_trades_security ON trades (security_id);
CREATE INDEX idx_trades_supersedes ON trades (supersedes) WHERE supersedes IS NOT NULL;
CREATE INDEX idx_trades_linked ON trades (linked_trade_id) WHERE linked_trade_id IS NOT NULL;
CREATE INDEX idx_trades_pending ON trades (portfolio_id, status) WHERE status = 'proposed';
