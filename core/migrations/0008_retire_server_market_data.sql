-- Core migration 0008: retire the server's outside-data tables (doc 12).
-- The app fetches market data, SEC data and the ticker directory on the device, so the server no
-- longer keeps the ticker directory or counts provider credits. Fund data tables are untouched,
-- including securities_fts.

DROP TRIGGER IF EXISTS security_directory_fts_insert;
DROP TRIGGER IF EXISTS security_directory_fts_update;
DROP TRIGGER IF EXISTS security_directory_fts_delete;
DROP TABLE IF EXISTS security_directory_fts;

DROP INDEX IF EXISTS idx_security_directory_cik;
DROP INDEX IF EXISTS idx_security_directory_symbol;
DROP TABLE IF EXISTS security_directory;

DROP TABLE IF EXISTS provider_usage;
