/** A row of GET /api/securities and the body of resolve, create and update. */
export interface Security {
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  assetClass: string;
  currency: string;
  isin: string | null;
  active: boolean;
  version: number;
}

export const ASSET_CLASSES = ["equity", "etf", "option", "future", "fx", "cash", "bond"] as const;

/** MIC codes offered in the form. The server accepts any 3 to 12 character MIC. */
export const EXCHANGES = [
  { value: "XNAS", label: "XNAS Nasdaq" },
  { value: "XNYS", label: "XNYS NYSE" },
  { value: "ARCX", label: "ARCX NYSE Arca" },
  { value: "XASE", label: "XASE NYSE American" },
  { value: "XLON", label: "XLON London" },
  { value: "XETR", label: "XETR Xetra" },
  { value: "XTSE", label: "XTSE Toronto" },
  { value: "XHKG", label: "XHKG Hong Kong" },
  { value: "XASX", label: "XASX Australia" },
] as const;

export const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
