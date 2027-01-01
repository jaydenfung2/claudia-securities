import { getPlatform } from "@shared/platform";

export interface FallbackQuote {
  symbol: string;
  price: number;
  prevClose: number | null;
  changePct: number | null;
  volume: number | null;
  high: number | null;
  low: number | null;
  week52High: number | null;
  week52Low: number | null;
  asOf: string;
  source: "cboe";
}

const TTL_MS = 2 * 60_000;
const NON_US_SUFFIXES = new Set([
  "L", "T", "F", "S", "V", "HK", "TO", "PA", "DE", "AX", "SS", "SZ", "AS", "MI", "MC", "SW", "ST", "OL", "CO", "HE", "KS", "KQ", "TW", "NS", "BO", "SA", "MX", "SI",
]);
const cache = new Map<string, { at: number; value: FallbackQuote | null }>();

function normalizeUsSymbol(raw: string): string | null {
  const s = raw.trim().toUpperCase();
  if (!s) return null;
  const base = s.includes(":") ? (s.split(":").at(-1) ?? "") : s;
  if (s.includes(":")) {
    const mic = s.split(":")[0] ?? "";
    if (!["XNAS", "XNYS", "ARCX", "BATS", "XASE", "IEXG"].includes(mic)) return null;
  }
  const parts = base.split(".");
  if (parts.length > 1) {
    const suffix = parts.at(-1) ?? "";
    if (NON_US_SUFFIXES.has(suffix) || suffix.length !== 1) return null;
  }
  if (!/^[A-Z]{1,5}(?:[.-][A-Z]{1,2})?$/.test(base)) return null;
  return base;
}

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Parses Cboe delayed options JSON envelope for underlying quote fields. */
export function parseCboeQuote(symbol: string, raw: unknown): FallbackQuote | null {
  const data = (raw as { data?: Record<string, unknown> } | null)?.data;
  if (!data) return null;
  const price = num(data["current_price"]);
  if (price === null || !(price > 0)) return null;
  const prevClose = num(data["prev_day_close"]);
  const changePct =
    num(data["price_change_percent"]) ??
    (prevClose !== null && prevClose > 0 ? ((price - prevClose) / prevClose) * 100 : null);
  return {
    symbol,
    price,
    prevClose,
    changePct,
    volume: num(data["volume"]),
    high: num(data["high"]),
    low: num(data["low"]),
    week52High: num(data["high_52w"]),
    week52Low: num(data["low_52w"]),
    asOf: typeof data["timestamp"] === "string" ? data["timestamp"] : new Date().toISOString(),
    source: "cboe",
  };
}

/**
 * Fetches a keyless delayed underlying quote from Cboe (already whitelisted)
 * for US equities and ETFs when no Twelve Data quote is available.
 */
export async function fetchCboeQuote(symbol: string): Promise<FallbackQuote | null> {
  const clean = normalizeUsSymbol(symbol);
  if (!clean) return null;
  const hit = cache.get(clean);
  if (hit && Date.now() - hit.at <= TTL_MS) return hit.value;
  try {
    const res = await getPlatform().external(
      "cboe",
      `/api/global/delayed_quotes/options/${encodeURIComponent(clean)}.json`,
    );
    if (res.status < 200 || res.status >= 300) {
      cache.set(clean, { at: Date.now(), value: null });
      return null;
    }
    const parsed = parseCboeQuote(clean, JSON.parse(res.body));
    cache.set(clean, { at: Date.now(), value: parsed });
    return parsed;
  } catch {
    return null;
  }
}

export function clearCboeQuoteCache(): void {
  cache.clear();
}
