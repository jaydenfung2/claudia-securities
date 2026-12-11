// Pure functions for the ticker directory importer: parse the Nasdaq Trader symbol files and build
// idempotent SQL. No I/O here so the unit tests can import it.

export const SOURCE = "nasdaqtrader";
export const MIN_ROWS = 3000;
export const NASDAQ_URL = "https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt";
export const OTHER_URL = "https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt";
export const SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers_exchange.json";

/**
 * Key used to match a ticker between the Nasdaq files and SEC's list. SEC writes share classes with
 * "-" (BRK-B), Nasdaq Trader with "." or "/" (BRK.B, BRK/B), so both sides drop . / - and upper-case.
 * Two different tickers that differ only in those characters would collide; the first one wins.
 * @param {string} symbol
 */
export const secKey = (symbol) => symbol.toUpperCase().replace(/[./-]/g, "");

/**
 * Parses SEC's company_tickers_exchange.json ({fields:[...], data:[[cik,name,ticker,exchange],...]})
 * into Map(secKey(ticker) -> CIK padded to 10 digits). Columns are found by name. Bad rows are skipped.
 * @param {unknown} json
 * @returns {Map<string, string>}
 */
export function parseSecTickers(json) {
  /** @type {Map<string, string>} */
  const out = new Map();
  const obj = /** @type {{ fields?: unknown, data?: unknown } | null} */ (json);
  if (!obj || !Array.isArray(obj.fields) || !Array.isArray(obj.data)) throw new Error("Not a company_tickers_exchange.json document.");
  const fields = obj.fields.map((f) => String(f).toLowerCase());
  const ci = fields.indexOf("cik");
  const ti = fields.indexOf("ticker");
  if (ci < 0 || ti < 0) throw new Error('SEC file has no "cik" or "ticker" field.');
  for (const row of obj.data) {
    if (!Array.isArray(row)) continue;
    const cik = String(row[ci] ?? "").trim();
    const ticker = String(row[ti] ?? "").trim();
    if (!/^\d{1,10}$/.test(cik) || ticker === "") continue;
    const key = secKey(ticker);
    if (key !== "" && !out.has(key)) out.set(key, cik.padStart(10, "0"));
  }
  return out;
}

/** Same rule as symbolField in core/api/securities.ts (after upper-casing). */
export const SYMBOL_RE = /^[A-Z0-9][A-Z0-9._\-/]{0,19}$/;

/** otherlisted.txt "Exchange" column -> MIC. */
export const OTHER_EXCHANGES = { A: "XASE", N: "XNYS", P: "ARCX", Z: "BATS", V: "IEXG" };

/**
 * @typedef {{ directoryId: string, symbol: string, exchange: string, name: string, assetClass: 'equity' | 'etf' }} DirectoryRow
 * @typedef {{ rows: DirectoryRow[], skippedTest: number, skippedBadSymbol: number, skippedUnknownExchange: number, skippedDuplicate: number }} ParseResult
 */

/**
 * Parses one pipe-delimited symbol file. Columns are found by header name (case-insensitive), the
 * "File Creation Time" footer and blank lines are ignored, CRLF and stray whitespace are tolerated.
 * @param {string} text
 * @param {{ kind: 'nasdaq' | 'other' }} opts
 * @returns {ParseResult}
 */
export function parseSymbolFile(text, { kind }) {
  /** @type {ParseResult} */
  const out = { rows: [], skippedTest: 0, skippedBadSymbol: 0, skippedUnknownExchange: 0, skippedDuplicate: 0 };
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const symbolHeader = kind === "nasdaq" ? "symbol" : "act symbol";

  /** @type {Record<string, number> | null} */
  let cols = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (line === "") continue;
    const cells = line.split("|").map((c) => c.trim());
    if (cols === null) {
      const idx = Object.fromEntries(cells.map((c, i) => [c.toLowerCase(), i]));
      if (!(symbolHeader in idx)) throw new Error(`Header row with a "${kind === "nasdaq" ? "Symbol" : "ACT Symbol"}" column not found.`);
      if (!("security name" in idx)) throw new Error('Header row has no "Security Name" column.');
      if (kind === "other" && !("exchange" in idx)) throw new Error('Header row has no "Exchange" column.');
      cols = idx;
      continue;
    }
    if (/^file creation time/i.test(line)) continue;
    const get = (/** @type {string} */ name) => {
      const i = cols?.[name];
      return i === undefined ? "" : (cells[i] ?? "");
    };

    if (get("test issue").toUpperCase() === "Y") {
      out.skippedTest++;
      continue;
    }
    const symbol = get(symbolHeader).toUpperCase();
    if (!SYMBOL_RE.test(symbol)) {
      out.skippedBadSymbol++;
      continue;
    }
    let exchange;
    if (kind === "nasdaq") {
      exchange = "XNAS";
    } else {
      exchange = OTHER_EXCHANGES[/** @type {keyof typeof OTHER_EXCHANGES} */ (get("exchange").toUpperCase())];
      if (!exchange) {
        out.skippedUnknownExchange++;
        continue;
      }
    }
    out.rows.push({
      directoryId: `${exchange}:${symbol}`,
      symbol,
      exchange,
      name: get("security name") || symbol,
      assetClass: get("etf").toUpperCase() === "Y" ? "etf" : "equity",
    });
  }
  if (cols === null) throw new Error("File is empty or has no header row.");
  return out;
}

/**
 * Merges parse results in order; the first occurrence of a directoryId wins.
 * @param {ParseResult[]} results
 * @returns {ParseResult}
 */
export function mergeParsed(results) {
  /** @type {ParseResult} */
  const merged = { rows: [], skippedTest: 0, skippedBadSymbol: 0, skippedUnknownExchange: 0, skippedDuplicate: 0 };
  const seen = new Set();
  for (const r of results) {
    merged.skippedTest += r.skippedTest;
    merged.skippedBadSymbol += r.skippedBadSymbol;
    merged.skippedUnknownExchange += r.skippedUnknownExchange;
    merged.skippedDuplicate += r.skippedDuplicate;
    for (const row of r.rows) {
      if (seen.has(row.directoryId)) {
        merged.skippedDuplicate++;
        continue;
      }
      seen.add(row.directoryId);
      merged.rows.push(row);
    }
  }
  return merged;
}

/** @param {DirectoryRow[]} rows */
export function countByExchange(rows) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const r of rows) counts[r.exchange] = (counts[r.exchange] ?? 0) + 1;
  return counts;
}

/** SQL string literal: single quotes doubled. */
export const sqlString = (/** @type {string} */ s) => `'${s.replaceAll("'", "''")}'`;

/**
 * Builds the import script: one upsert per row, then deactivates tickers not seen in this run.
 * Rows are never deleted. Safe to re-run.
 * @param {DirectoryRow[]} rows
 * @param {string} runTimestamp UTC ISO timestamp for this run
 * @param {Map<string, string>} [ciks] from parseSecTickers; when given, cik is written on insert and update
 *   (NULL for tickers SEC does not list). When omitted, existing ciks are left alone.
 * @returns {string}
 */
export function buildSql(rows, runTimestamp, ciks) {
  const ts = sqlString(runTimestamp);
  const src = sqlString(SOURCE);
  const lines = [`-- Ticker directory import (${SOURCE}) ${runTimestamp}: ${rows.length} rows`];
  for (const r of rows) {
    const cikSql = ciks ? (ciks.has(secKey(r.symbol)) ? sqlString(/** @type {string} */ (ciks.get(secKey(r.symbol)))) : "NULL") : null;
    lines.push(
      `INSERT INTO security_directory (directory_id, symbol, exchange, name, asset_class, currency, active, source, last_seen${cikSql === null ? "" : ", cik"}) ` +
        `VALUES (${sqlString(r.directoryId)}, ${sqlString(r.symbol)}, ${sqlString(r.exchange)}, ${sqlString(r.name)}, ${sqlString(r.assetClass)}, 'USD', 1, ${src}, ${ts}${cikSql === null ? "" : `, ${cikSql}`}) ` +
        `ON CONFLICT(directory_id) DO UPDATE SET name = excluded.name, asset_class = excluded.asset_class, active = 1, ` +
        `last_seen = excluded.last_seen, source = excluded.source${cikSql === null ? "" : ", cik = excluded.cik"};`,
    );
  }
  lines.push(`UPDATE security_directory SET active = 0 WHERE source = ${src} AND last_seen < ${ts} AND active = 1;`);
  return lines.join("\n") + "\n";
}
