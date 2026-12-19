export interface MonList {
  listId: string;
  name: string;
  symbols: string[];
  isShared: boolean;
  note: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

export interface MonRow {
  symbol: string;
  listingId: string | null;
  name: string;
  currency: string;
  price: number | null;
  prevClose: number | null;
  change1dPct: number | null;
  change5dPct: number | null;
  change1mPct: number | null;
  changeYtdPct: number | null;
  volume: number | null;
  avgVolume: number | null;
  relVolume: number | null;
  week52High: number | null;
  week52Low: number | null;
  dist52wHighPct: number | null;
  dist52wLowPct: number | null;
  marketValue: number | null;
  sparkline: number[];
  stale: boolean;
}

export interface TreemapItem {
  symbol: string;
  name?: string;
  value: number;
  changePct: number | null;
  price?: number | null;
}

export interface TreemapRect {
  symbol: string;
  name?: string;
  value: number;
  changePct: number | null;
  price?: number | null;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MoversBoard {
  gainers: MonRow[];
  losers: MonRow[];
  unusualVol: MonRow[];
  near52wHigh: MonRow[];
  near52wLow: MonRow[];
}
