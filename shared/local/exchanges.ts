/**
 * Exchange prefixes people type (NASDAQ:MSFT) mapped to MIC codes. Same table as core/api/exchanges.ts
 * (the server's copy); a word that is not in the table is taken to be a MIC already.
 */
const EXCHANGE_PREFIX_TO_MIC: Readonly<Record<string, string>> = {
  NASDAQ: "XNAS",
  NYSE: "XNYS",
  AMEX: "XASE",
  ARCA: "ARCX",
  NYSEARCA: "ARCX",
  LSE: "XLON",
  LON: "XLON",
  LN: "XLON",
  TSX: "XTSE",
  XETRA: "XETR",
  ETR: "XETR",
  FRA: "XFRA",
  BATS: "BATS",
  CBOE: "BATS",
  HKEX: "XHKG",
  ASX: "XASX",
};

export function exchangeToMic(prefix: string): string {
  const upper = prefix.toUpperCase();
  return EXCHANGE_PREFIX_TO_MIC[upper] ?? upper;
}
