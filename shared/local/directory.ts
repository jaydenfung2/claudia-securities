/**
 * The ticker directory, built on the device from the Nasdaq Trader symbol files and SEC's ticker list
 * (port of scripts/directory/lib.mjs). Fetched through the platform, parsed here, stored in IndexedDB.
 */
import { getPlatform, type RawResponse } from "../platform";
import { dbBatch, dbCount, kvGet } from "./db";
import { bumpLocalVersion } from "./store";

export const NASDAQ_PATH = "/dynamic/SymDir/nasdaqlisted.txt";
export const OTHER_PATH = "/dynamic/SymDir/otherlisted.txt";
export const SEC_TICKERS_PATH = "/files/company_tickers_exchange.json";
export const MIN_ROWS = 3000;
export const DIRECTORY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** A row of the local `directory` store. */
export interface DirectoryRow {
  /** "<MIC>:<SYMBOL>" */
  directoryId: string;
  symbol: string;
  exchange: string;
  name: string;
  assetClass: "equity" | "etf";
  currency: "USD";
  active: true;
  /** 10 digits, or null when SEC does not list the ticker. */
  cik: string | null;
}

type ParsedRow = Pick<DirectoryRow, "directoryId" | "symbol" | "exchange" | "name" | "assetClass">;

export interface ParseResult {
  rows: ParsedRow[];
  skippedTest: number;
  skippedBadSymbol: number;
  skippedUnknownExchange: number;
  skippedDuplicate: number;
}

/**
 * Key used to match a ticker between the Nasdaq files and SEC's list. SEC writes share classes with "-"
 * (BRK-B), Nasdaq Trader with "." or "/", so both sides drop . / - and upper-case.
 */
export const secKey = (symbol: string): string => symbol.toUpperCase().replace(/[./-]/g, "");

/** Parses company_tickers_exchange.json ({fields, data}) into Map(secKey(ticker) -> CIK padded to 10 digits). */
export function parseSecTickers(json: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const obj = json as { fields?: unknown; data?: unknown } | null;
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
const SYMBOL_RE = /^[A-Z0-9][A-Z0-9._\-/]{0,19}$/;

/** otherlisted.txt "Exchange" column -> MIC. */
const OTHER_EXCHANGES: Record<string, string> = { A: "XASE", N: "XNYS", P: "ARCX", Z: "BATS", V: "IEXG" };

/**
 * Parses one pipe-delimited symbol file. Columns are found by header name (case-insensitive), the
 * "File Creation Time" footer and blank lines are ignored, CRLF and stray whitespace are tolerated.
 */
export function parseSymbolFile(text: string, opts: { kind: "nasdaq" | "other" }): ParseResult {
  const { kind } = opts;
  const out: ParseResult = { rows: [], skippedTest: 0, skippedBadSymbol: 0, skippedUnknownExchange: 0, skippedDuplicate: 0 };
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const symbolHeader = kind === "nasdaq" ? "symbol" : "act symbol";

  let cols: Record<string, number> | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (line === "") continue;
    const cells = line.split("|").map((c) => c.trim());
    if (cols === null) {
      const idx: Record<string, number> = Object.fromEntries(cells.map((c, i) => [c.toLowerCase(), i]));
      if (!(symbolHeader in idx)) throw new Error(`Header row with a "${kind === "nasdaq" ? "Symbol" : "ACT Symbol"}" column not found.`);
      if (!("security name" in idx)) throw new Error('Header row has no "Security Name" column.');
      if (kind === "other" && !("exchange" in idx)) throw new Error('Header row has no "Exchange" column.');
      cols = idx;
      continue;
    }
    if (/^file creation time/i.test(line)) continue;
    const header = cols;
    const get = (name: string): string => {
      const i = header[name];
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
    let exchange: string | undefined;
    if (kind === "nasdaq") exchange = "XNAS";
    else {
      exchange = OTHER_EXCHANGES[get("exchange").toUpperCase()];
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

/** Merges parse results in order; the first occurrence of a directoryId wins. */
export function mergeParsed(results: readonly ParseResult[]): ParseResult {
  const merged: ParseResult = { rows: [], skippedTest: 0, skippedBadSymbol: 0, skippedUnknownExchange: 0, skippedDuplicate: 0 };
  const seen = new Set<string>();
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

/** Joins parsed rows with the SEC CIK map into store rows. */
export function toDirectoryRows(rows: readonly ParsedRow[], ciks: ReadonlyMap<string, string> | null): DirectoryRow[] {
  return rows.map((r) => ({ ...r, currency: "USD", active: true, cik: ciks?.get(secKey(r.symbol)) ?? null }));
}

let directoryGeneration = 0;
/** Goes up whenever the directory store is replaced; local routes use it to drop their search cache. */
export const getDirectoryGeneration = (): number => directoryGeneration;

function okText(res: RawResponse, what: string): string {
  if (res.status < 200 || res.status >= 300) throw new Error(`${what} download failed: HTTP ${res.status}`);
  return res.body;
}

let building: Promise<number> | null = null;

/**
 * Downloads and parses the directory and replaces the local store. Resolves with the row count.
 * The two Nasdaq Trader files are required; SEC's list is optional (CIKs stay empty without it).
 * Fails without touching the old directory when fewer than `minRows` rows come out.
 */
export function buildDirectory(opts: { minRows?: number } = {}): Promise<number> {
  if (building) return building;
  const minRows = opts.minRows ?? MIN_ROWS;
  const p = (async () => {
    const platform = getPlatform();
    const [nasdaq, other, sec] = await Promise.all([
      platform.external("nasdaqtrader", NASDAQ_PATH),
      platform.external("nasdaqtrader", OTHER_PATH),
      platform.external("sec-www", SEC_TICKERS_PATH).catch(() => null),
    ]);
    const merged = mergeParsed([
      parseSymbolFile(okText(nasdaq, "nasdaqlisted.txt"), { kind: "nasdaq" }),
      parseSymbolFile(okText(other, "otherlisted.txt"), { kind: "other" }),
    ]);
    if (merged.rows.length < minRows) throw new Error(`Directory download looks wrong: only ${merged.rows.length} tickers.`);
    let ciks: Map<string, string> | null = null;
    try {
      if (sec && sec.status >= 200 && sec.status < 300) ciks = parseSecTickers(JSON.parse(sec.body));
    } catch {
      ciks = null;
    }
    const rows = toDirectoryRows(merged.rows, ciks);
    await dbBatch([
      { store: "directory", clear: true },
      { store: "directory", put: rows },
      { store: "kv", put: [{ key: "lastDirectoryAt", value: new Date().toISOString() }] },
    ]);
    directoryGeneration++;
    bumpLocalVersion();
    return rows.length;
  })().finally(() => {
    building = null;
  });
  building = p;
  return p;
}

/** Rebuild when the directory is empty or older than 7 days. Never throws. */
export async function refreshDirectoryIfStale(opts: { minRows?: number; now?: number } = {}): Promise<void> {
  try {
    const at = await kvGet<string>("lastDirectoryAt");
    const age = (opts.now ?? Date.now()) - (at ? Date.parse(at) || 0 : 0);
    if (at && age < DIRECTORY_MAX_AGE_MS && (await dbCount("directory")) > 0) return;
    await buildDirectory(opts.minRows === undefined ? {} : { minRows: opts.minRows });
  } catch {
    // Offline or a bad download: the old directory (if any) stays, and we try again next start.
  }
}

