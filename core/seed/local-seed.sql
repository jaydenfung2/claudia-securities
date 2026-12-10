-- Local start-up data: the first admin user and the fund's one portfolio, empty.
-- Apply with: npm run db:seed:local (always --local). Idempotent.
-- For invented securities and trades to try things out, use npm run db:seed:demo
-- on a separate local database instead, never alongside real data.

INSERT OR IGNORE INTO users (user_id, email, username, initials, role, active)
VALUES ('user_jayden', 'jaydenfung1@gmail.com', 'jayden', 'JF', 'admin', 1);

INSERT OR IGNORE INTO portfolios (portfolio_id, name, base_currency, strategy)
VALUES ('pf_main', 'Main fund', 'GBP', NULL);
