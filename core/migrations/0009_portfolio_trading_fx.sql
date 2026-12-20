-- Core migration 0009: portfolio settings and trade FX / settlement fields.
ALTER TABLE portfolios ADD COLUMN starting_capital TEXT NOT NULL DEFAULT '10000';
ALTER TABLE portfolios ADD COLUMN inception_date TEXT;
ALTER TABLE portfolios ADD COLUMN benchmark_symbol TEXT NOT NULL DEFAULT 'SPY';

ALTER TABLE trades ADD COLUMN fx_rate TEXT;
ALTER TABLE trades ADD COLUMN settlement_currency TEXT;
ALTER TABLE trades ADD COLUMN sizing_mode TEXT;
ALTER TABLE trades ADD COLUMN exec_price_source TEXT;
ALTER TABLE trades ADD COLUMN linked_trade_id TEXT REFERENCES trades (trade_id);
CREATE INDEX idx_trades_linked ON trades (linked_trade_id) WHERE linked_trade_id IS NOT NULL;
