# Ticker directory import

Loads the US ticker list from the Nasdaq Trader symbol files (`nasdaqlisted.txt`, `otherlisted.txt`)
into the `security_directory` table, which backs `GET /api/directory/search`.

On the Mac:

```
npm run db:migrate:local
npm run directory:import
```

Options (after `--`): `--remote` targets remote D1 instead of local, and
`--nasdaq-file <path> --other-file <path>` read local copies instead of downloading.

The import is idempotent. Rerun it weekly to refresh names and pick up new listings. Tickers that
disappear from the files are set inactive, never deleted. It refuses to run if fewer than 3000 valid
rows are parsed, and prints a summary before touching the database.

## SEC company numbers (CIK)

The import also stores each US ticker's SEC CIK (10 digits) in `security_directory.cik`, taken from
`https://www.sec.gov/files/company_tickers_exchange.json`. SEC asks automated clients to identify
themselves, so give a contact address with `SEC_CONTACT_EMAIL=you@example.com` or `--sec-email <addr>` (by default it uses `DEV_USER_EMAIL` from `.dev.vars` when set)
(sent as `User-Agent: Claudia Securities directory import <addr>`). Without an address, or if the
download fails, the import warns and carries on without CIKs (existing CIKs are left untouched).
`--sec-file <path>` reads a saved copy of the JSON instead of downloading.

Tickers are matched after dropping `.`, `/` and `-` (SEC writes `BRK-B`, Nasdaq writes `BRK.B`).
When a CIK map is available, tickers SEC does not list get a NULL cik. The Worker uses the CIK for
`/api/fundamentals`.
