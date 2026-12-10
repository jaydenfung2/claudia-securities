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
