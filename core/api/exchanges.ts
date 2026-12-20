/**
 * Common exchange prefixes people type (NASDAQ:MSFT) mapped to MIC codes, the
 * form stored in securities.exchange. A word that is not in the table is taken
 * to be a MIC already (XNAS:MSFT). Extend as needed; keep values upper case.
 */
export const EXCHANGE_PREFIX_TO_MIC: Readonly<Record<string, string>> = {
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
