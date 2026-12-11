-- SEC company number (CIK, 10 digits with leading zeros) for US directory tickers, from SEC's
-- company_tickers_exchange.json. NULL when the ticker has no SEC filer (most ETFs, test symbols).
ALTER TABLE security_directory ADD COLUMN cik TEXT;
CREATE INDEX idx_security_directory_cik ON security_directory (cik);
