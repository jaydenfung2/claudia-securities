-- Core migration 0002: reference data and the book (doc 03).
-- Conventions: UTC ISO 8601 text timestamps, decimals as TEXT, nothing deleted,
-- `version` on every row an admin or trader can edit.

-- ---------------------------------------------------------------- securities
CREATE TABLE securities (
  security_id TEXT PRIMARY KEY,
  symbol      TEXT NOT NULL,                       -- display symbol, upper case, e.g. MSFT
  exchange    TEXT NOT NULL,                       -- MIC, e.g. XNAS (pseudo-venue CASH for cash lines)
  name        TEXT NOT NULL,
  asset_class TEXT NOT NULL CHECK (asset_class IN ('equity', 'etf', 'option', 'future', 'fx', 'cash', 'bond')),
  currency    TEXT NOT NULL CHECK (length(currency) = 3),
  isin        TEXT,
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version     INTEGER NOT NULL DEFAULT 1,
  UNIQUE (symbol, exchange)
);
CREATE INDEX idx_securities_isin ON securities (isin) WHERE isin IS NOT NULL;

-- Provider symbol -> our id. No feature converts tickers itself.
CREATE TABLE security_aliases (
  security_id     TEXT NOT NULL REFERENCES securities (security_id),
  provider        TEXT NOT NULL,
  provider_symbol TEXT NOT NULL,
  UNIQUE (provider, provider_symbol)
);
CREATE INDEX idx_security_aliases_security ON security_aliases (security_id);

-- Full-text index over symbol, name and ISIN. Standalone (not external-content)
-- so it never depends on securities.rowid, which VACUUM may renumber. It is
-- kept in sync by the triggers below. security_id is stored, not indexed.
CREATE VIRTUAL TABLE securities_fts USING fts5 (
  security_id UNINDEXED,
  symbol,
  name,
  isin,
  tokenize = 'unicode61'
);

CREATE TRIGGER securities_fts_insert AFTER INSERT ON securities
BEGIN
  INSERT INTO securities_fts (security_id, symbol, name, isin)
  VALUES (new.security_id, new.symbol, new.name, coalesce(new.isin, ''));
END;

CREATE TRIGGER securities_fts_update AFTER UPDATE OF security_id, symbol, name, isin ON securities
BEGIN
  DELETE FROM securities_fts WHERE security_id = old.security_id;
  INSERT INTO securities_fts (security_id, symbol, name, isin)
  VALUES (new.security_id, new.symbol, new.name, coalesce(new.isin, ''));
END;

-- Securities are never deleted (doc 03), but keep the index honest if one is.
CREATE TRIGGER securities_fts_delete AFTER DELETE ON securities
BEGIN
  DELETE FROM securities_fts WHERE security_id = old.security_id;
END;

-- ----------------------------------------------------------------- portfolios
CREATE TABLE portfolios (
  portfolio_id  TEXT PRIMARY KEY,
  name          TEXT NOT NULL UNIQUE,
  base_currency TEXT NOT NULL DEFAULT 'GBP' CHECK (length(base_currency) = 3),
  strategy      TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version       INTEGER NOT NULL DEFAULT 1
);

-- --------------------------------------------------------------------- trades
-- Source of truth. Never deleted: cancelled or superseded instead.
CREATE TABLE trades (
  trade_id     TEXT PRIMARY KEY,
  portfolio_id TEXT NOT NULL REFERENCES portfolios (portfolio_id),
  security_id  TEXT NOT NULL REFERENCES securities (security_id),
  side         TEXT NOT NULL CHECK (side IN ('buy', 'sell', 'short', 'cover')),
  quantity     TEXT NOT NULL,                      -- decimal, positive
  price        TEXT NOT NULL,                      -- decimal, in the security's currency
  fees         TEXT NOT NULL DEFAULT '0',          -- decimal
  trade_date   TEXT NOT NULL,                      -- UK trade date, YYYY-MM-DD
  settle_date  TEXT,
  status       TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'cancelled', 'amended')),
  supersedes   TEXT REFERENCES trades (trade_id),  -- the trade this one amends
  note         TEXT,
  created_by   TEXT NOT NULL REFERENCES users (user_id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version      INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_trades_portfolio_date ON trades (portfolio_id, trade_date DESC, created_at DESC, trade_id DESC);
CREATE INDEX idx_trades_portfolio_security ON trades (portfolio_id, security_id);
CREATE INDEX idx_trades_security ON trades (security_id);
CREATE INDEX idx_trades_supersedes ON trades (supersedes) WHERE supersedes IS NOT NULL;

-- ------------------------------------------------------------------ positions
-- Cache derived from trades by core/positions.ts. Rebuildable at any time.
CREATE TABLE positions (
  portfolio_id TEXT NOT NULL REFERENCES portfolios (portfolio_id),
  security_id  TEXT NOT NULL REFERENCES securities (security_id),
  quantity     TEXT NOT NULL,                      -- signed decimal, canonical ("0" when closed)
  avg_cost     TEXT NOT NULL,
  realised_pnl TEXT NOT NULL,
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (portfolio_id, security_id)
);
CREATE INDEX idx_positions_security ON positions (security_id);

-- ---------------------------------------------------------- corporate_actions
CREATE TABLE corporate_actions (
  action_id       TEXT PRIMARY KEY,
  security_id     TEXT NOT NULL REFERENCES securities (security_id),
  type            TEXT NOT NULL CHECK (type IN ('split', 'dividend', 'ticker_change')),
  effective_date  TEXT NOT NULL,
  ratio_or_amount TEXT NOT NULL,
  created_by      TEXT NOT NULL REFERENCES users (user_id),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version         INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_corporate_actions_security_date ON corporate_actions (security_id, effective_date);

-- ------------------------------------------------------- daily market history
-- Closing prices only. Intraday data never goes to D1.
CREATE TABLE prices_daily (
  security_id TEXT NOT NULL REFERENCES securities (security_id),
  date        TEXT NOT NULL,
  close       TEXT NOT NULL,
  source      TEXT NOT NULL,
  PRIMARY KEY (security_id, date)
);

CREATE TABLE fx_daily (
  pair TEXT NOT NULL,                              -- e.g. USDGBP
  date TEXT NOT NULL,
  rate TEXT NOT NULL,
  PRIMARY KEY (pair, date)
);

CREATE TABLE nav_history (
  portfolio_id TEXT NOT NULL REFERENCES portfolios (portfolio_id),
  date         TEXT NOT NULL,
  nav          TEXT NOT NULL,
  cash         TEXT NOT NULL,
  PRIMARY KEY (portfolio_id, date)
);
