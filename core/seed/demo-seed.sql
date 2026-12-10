-- ============================================================================
-- LOCAL TEST DATA ONLY.
-- Apply with: npm run db:seed:demo (always --local). Never apply this file to
-- the preview or production databases: the securities, portfolio and trades
-- below are invented, and the real book must only contain real trades (doc 03).
-- Idempotent: every statement is INSERT OR IGNORE, so running it twice changes
-- nothing. The fixed ids below make that possible.
-- ============================================================================

-- Local admin (matches .dev.vars.example).
INSERT OR IGNORE INTO users (user_id, email, username, initials, role, active)
VALUES ('user_jayden', 'jaydenfung1@gmail.com', 'jayden', 'JF', 'admin', 1);

-- Well-known securities. The GBP cash line uses the pseudo-venue CASH.
-- London prices below are in pounds (GBP), to keep this test data simple.
INSERT OR IGNORE INTO securities (security_id, symbol, exchange, name, asset_class, currency, isin) VALUES
  ('sec_seed_msft', 'MSFT', 'XNAS', 'Microsoft Corporation',            'equity', 'USD', 'US5949181045'),
  ('sec_seed_aapl', 'AAPL', 'XNAS', 'Apple Inc.',                       'equity', 'USD', 'US0378331005'),
  ('sec_seed_vod',  'VOD',  'XLON', 'Vodafone Group Plc',               'equity', 'GBP', 'GB00BH4HKS39'),
  ('sec_seed_hsba', 'HSBA', 'XLON', 'HSBC Holdings Plc',                'equity', 'GBP', 'GB0005405286'),
  ('sec_seed_spy',  'SPY',  'ARCX', 'SPDR S&P 500 ETF Trust',           'etf',    'USD', 'US78462F1030'),
  ('sec_seed_gbp',  'GBP',  'CASH', 'Pound Sterling cash',              'cash',   'GBP', NULL);

INSERT OR IGNORE INTO portfolios (portfolio_id, name, base_currency, strategy)
VALUES ('pf_seed_main', 'Main fund', 'GBP', 'Local test portfolio');

-- Example trades. Covers: adds and a partial sell (MSFT), a round trip to zero
-- (HSBA), a short with a partial cover (SPY), an amended trade (AAPL: the first
-- buy is superseded by a corrected one), a cancelled trade (VOD) and cash.
INSERT OR IGNORE INTO trades
  (trade_id, portfolio_id, security_id, side, quantity, price, fees, trade_date, settle_date, status, supersedes, note, created_by, created_at)
VALUES
  ('tr_seed_01', 'pf_seed_main', 'sec_seed_gbp',  'buy',   '1000000', '1',      '0',  '2026-01-05', '2026-01-05', 'booked',    NULL,         'Opening cash',                'user_jayden', '2026-01-05T09:00:00.000Z'),
  ('tr_seed_02', 'pf_seed_main', 'sec_seed_msft', 'buy',   '100',     '410.50', '5',  '2026-01-15', '2026-01-17', 'booked',    NULL,         NULL,                          'user_jayden', '2026-01-15T14:35:00.000Z'),
  ('tr_seed_03', 'pf_seed_main', 'sec_seed_msft', 'buy',   '50',      '425',    '5',  '2026-02-10', '2026-02-12', 'booked',    NULL,         NULL,                          'user_jayden', '2026-02-10T15:02:00.000Z'),
  ('tr_seed_04', 'pf_seed_main', 'sec_seed_msft', 'sell',  '60',      '440',    '5',  '2026-03-03', '2026-03-05', 'booked',    NULL,         'Trim',                        'user_jayden', '2026-03-03T10:12:00.000Z'),
  ('tr_seed_05', 'pf_seed_main', 'sec_seed_vod',  'buy',   '10000',   '0.721',  '25', '2026-01-20', '2026-01-22', 'booked',    NULL,         NULL,                          'user_jayden', '2026-01-20T08:30:00.000Z'),
  ('tr_seed_06', 'pf_seed_main', 'sec_seed_vod',  'buy',   '99999',   '0.5',    '0',  '2026-01-21', '2026-01-23', 'cancelled', NULL,         'Fat finger, cancelled',       'user_jayden', '2026-01-21T08:31:00.000Z'),
  ('tr_seed_07', 'pf_seed_main', 'sec_seed_hsba', 'buy',   '2000',    '8.95',   '10', '2026-01-22', '2026-01-24', 'booked',    NULL,         NULL,                          'user_jayden', '2026-01-22T09:10:00.000Z'),
  ('tr_seed_08', 'pf_seed_main', 'sec_seed_hsba', 'sell',  '2000',    '9.4',    '10', '2026-03-12', '2026-03-14', 'booked',    NULL,         'Closed out',                  'user_jayden', '2026-03-12T11:45:00.000Z'),
  ('tr_seed_09', 'pf_seed_main', 'sec_seed_spy',  'short', '20',      '600.25', '2',  '2026-02-02', '2026-02-04', 'booked',    NULL,         'Hedge',                       'user_jayden', '2026-02-02T16:00:00.000Z'),
  ('tr_seed_10', 'pf_seed_main', 'sec_seed_spy',  'cover', '5',       '590.1',  '2',  '2026-02-20', '2026-02-24', 'booked',    NULL,         NULL,                          'user_jayden', '2026-02-20T16:05:00.000Z'),
  ('tr_seed_11', 'pf_seed_main', 'sec_seed_aapl', 'buy',   '30',      '230',    '3',  '2026-02-05', '2026-02-07', 'amended',   NULL,         'Wrong price, amended',        'user_jayden', '2026-02-05T15:20:00.000Z'),
  ('tr_seed_12', 'pf_seed_main', 'sec_seed_aapl', 'buy',   '30',      '231.5',  '3',  '2026-02-05', '2026-02-07', 'booked',    'tr_seed_11', 'Corrected price',             'user_jayden', '2026-02-06T09:00:00.000Z');

-- Positions: what core/positions.ts derives from the trades above (the test
-- core/seed/seed.test.ts checks these rows against it). INSERT OR IGNORE: the app
-- rebuilds positions after every booked trade, and that is authoritative.
INSERT OR IGNORE INTO positions (portfolio_id, security_id, quantity, avg_cost, realised_pnl) VALUES
  ('pf_seed_main', 'sec_seed_aapl', '30', '231.5', '-3'),
  ('pf_seed_main', 'sec_seed_gbp', '1000000', '1', '0'),
  ('pf_seed_main', 'sec_seed_hsba', '0', '0', '880'),
  ('pf_seed_main', 'sec_seed_msft', '90', '415.33333333', '1465'),
  ('pf_seed_main', 'sec_seed_spy', '-15', '600.25', '46.75'),
  ('pf_seed_main', 'sec_seed_vod', '10000', '0.721', '-25');
