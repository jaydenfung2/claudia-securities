-- Core migration 0003: market data request budget (doc 05).
-- prices_daily and fx_daily already exist (0002) and are reused. Latest prices live in the
-- Worker cache, never in D1.

-- Provider credits spent per UTC day, counted by this system (not read back from the provider).
CREATE TABLE provider_usage (
  provider TEXT NOT NULL,                          -- e.g. twelvedata
  day      TEXT NOT NULL,                          -- UTC date, YYYY-MM-DD
  credits  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (provider, day)
);
