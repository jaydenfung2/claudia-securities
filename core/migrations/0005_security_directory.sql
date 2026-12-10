-- Ticker directory: a read-only lookup of every listed ticker (US first, from the Nasdaq Trader
-- symbol files). Separate from `securities`, which holds only what the fund trades or holds.
-- A directory row is promoted into `securities` on first use. Rows are never deleted by app code:
-- the importer sets active = 0 for tickers that dropped out of the source files.
CREATE TABLE security_directory (
  directory_id TEXT PRIMARY KEY,                   -- "<MIC>:<SYMBOL>", e.g. XNAS:NVDA
  symbol       TEXT NOT NULL,                      -- upper case
  exchange     TEXT NOT NULL,                      -- MIC
  name         TEXT NOT NULL,
  asset_class  TEXT NOT NULL CHECK (asset_class IN ('equity', 'etf')),
  currency     TEXT NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3),
  active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  source       TEXT,                               -- e.g. 'nasdaqtrader'
  last_seen    TEXT,                               -- UTC ISO timestamp of the last import that listed it
  UNIQUE (symbol, exchange)
);
-- Symbol prefix search (LIKE 'ABC%' on a BINARY-collated column can use this index).
CREATE INDEX idx_security_directory_symbol ON security_directory (symbol, exchange);

-- Standalone FTS5 index over symbol and name, same pattern as securities_fts.
CREATE VIRTUAL TABLE security_directory_fts USING fts5 (
  directory_id UNINDEXED,
  symbol,
  name,
  tokenize = 'unicode61'
);

CREATE TRIGGER security_directory_fts_insert AFTER INSERT ON security_directory
BEGIN
  INSERT INTO security_directory_fts (directory_id, symbol, name)
  VALUES (new.directory_id, new.symbol, new.name);
END;

CREATE TRIGGER security_directory_fts_update AFTER UPDATE OF directory_id, symbol, name ON security_directory
BEGIN
  DELETE FROM security_directory_fts WHERE directory_id = old.directory_id;
  INSERT INTO security_directory_fts (directory_id, symbol, name)
  VALUES (new.directory_id, new.symbol, new.name);
END;

CREATE TRIGGER security_directory_fts_delete AFTER DELETE ON security_directory
BEGIN
  DELETE FROM security_directory_fts WHERE directory_id = old.directory_id;
END;
