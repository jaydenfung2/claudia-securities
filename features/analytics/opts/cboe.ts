import { getPlatform } from "@shared/platform";
import type { OptionLeg } from "./types";

export interface OptionContract {
  contract: string;
  expiry: string;
  kind: "call" | "put";
  strike: number;
  bid: number;
  ask: number;
  mid: number;
  last: number;
  volume: number;
  openInterest: number;
  iv: number | null;
  delta: number | null;
  gamma: number | null;
  theta: number | null;
  vega: number | null;
}

export interface OptionsChain {
  symbol: string;
  spot: number;
  timestamp: string | null;
  expiries: string[];
  contracts: OptionContract[];
}

const OCC_RE = /^[A-Z0-9._-]+?(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;

/** Parses an OCC option symbol like NVDA261218C00150000 into expiry, kind and strike. */
export function parseOccSymbol(sym: string): { expiry: string; kind: "call" | "put"; strike: number } | null {
  const m = OCC_RE.exec(sym.trim().toUpperCase());
  if (!m) return null;
  const expiry = `20${m[1]}-${m[2]}-${m[3]}`;
  const kind = m[4] === "C" ? "call" : "put";
  const strike = Number(m[5]) / 1000;
  return Number.isFinite(strike) && strike > 0 ? { expiry, kind, strike } : null;
}

const numOrNull = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

const num0 = (v: unknown): number => numOrNull(v) ?? 0;

/** Parses Cboe delayed options JSON response. */
export function parseCboeChain(symbol: string, raw: unknown): OptionsChain {
  const root = (raw as { data?: Record<string, unknown>; timestamp?: string } | null) ?? {};
  const data = root.data ?? {};
  const spot = num0(data["current_price"] ?? data["close"] ?? data["last"]);
  const rawOptions = Array.isArray(data["options"]) ? (data["options"] as Record<string, unknown>[]) : [];

  const contracts: OptionContract[] = [];
  const expirySet = new Set<string>();
  for (const row of rawOptions) {
    const occ = String(row["option"] ?? "");
    const parsed = parseOccSymbol(occ);
    if (!parsed) continue;
    const bid = num0(row["bid"]);
    const ask = num0(row["ask"]);
    const last = num0(row["last_trade_price"]);
    const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : last || ask || bid;
    expirySet.add(parsed.expiry);
    contracts.push({
      contract: occ,
      expiry: parsed.expiry,
      kind: parsed.kind,
      strike: parsed.strike,
      bid,
      ask,
      mid,
      last,
      volume: num0(row["volume"]),
      openInterest: num0(row["open_interest"]),
      iv: numOrNull(row["iv"]),
      delta: numOrNull(row["delta"]),
      gamma: numOrNull(row["gamma"]),
      theta: numOrNull(row["theta"]),
      vega: numOrNull(row["vega"]),
    });
  }
  const expiries = [...expirySet].sort();
  contracts.sort((a, b) => a.expiry.localeCompare(b.expiry) || a.strike - b.strike || a.kind.localeCompare(b.kind));
  return {
    symbol: symbol.toUpperCase(),
    spot,
    timestamp: typeof root.timestamp === "string" ? root.timestamp : null,
    expiries,
    contracts,
  };
}

/** Fetches 15-minute delayed US options chain from Cboe public JSON CDN. */
export async function fetchCboeChain(symbol: string): Promise<OptionsChain> {
  const clean = symbol.trim().toUpperCase().replace(/[^A-Z0-9.-]/g, "");
  if (!clean) throw new Error("Ticker symbol is required.");
  const platform = getPlatform();
  for (const path of [`/api/global/delayed_quotes/options/${encodeURIComponent(clean)}.json`, `/api/global/delayed_quotes/options/_${encodeURIComponent(clean)}.json`]) {
    const res = await platform.external("cboe", path);
    if (res.status >= 200 && res.status < 300) {
      const chain = parseCboeChain(clean, JSON.parse(res.body));
      if (chain.contracts.length > 0) return chain;
    }
  }
  throw new Error(`No delayed options chain available from Cboe for ${clean}.`);
}

export interface ExpiryMetrics {
  dte: number;
  atmStrike: number | null;
  atmIv: number | null;
  expectedMoveAbs: number | null;
  expectedMovePct: number | null;
  putCallVol: number | null;
  putCallOi: number | null;
  maxPain: number | null;
}

/** Summary statistics for a single expiry slice. */
export function expiryMetrics(chain: OptionsChain, expiry: string, nowMs = Date.now()): ExpiryMetrics {
  const slice = chain.contracts.filter((c) => c.expiry === expiry);
  const expMs = Date.parse(`${expiry}T20:00:00Z`);
  const dte = Math.max(0, Math.round((expMs - nowMs) / 86_400_000));
  if (slice.length === 0) {
    return { dte, atmStrike: null, atmIv: null, expectedMoveAbs: null, expectedMovePct: null, putCallVol: null, putCallOi: null, maxPain: null };
  }

  let callVol = 0, putVol = 0, callOi = 0, putOi = 0;
  const strikes = [...new Set(slice.map((c) => c.strike))].sort((a, b) => a - b);
  for (const c of slice) {
    if (c.kind === "call") {
      callVol += c.volume;
      callOi += c.openInterest;
    } else {
      putVol += c.volume;
      putOi += c.openInterest;
    }
  }

  const atmStrike = strikes.reduce((best, k) => (Math.abs(k - chain.spot) < Math.abs(best - chain.spot) ? k : best), strikes[0]!);
  const atmCall = slice.find((c) => c.strike === atmStrike && c.kind === "call");
  const atmPut = slice.find((c) => c.strike === atmStrike && c.kind === "put");
  const ivs = [atmCall?.iv, atmPut?.iv].filter((v): v is number => typeof v === "number" && v > 0);
  const atmIv = ivs.length > 0 ? ivs.reduce((a, b) => a + b, 0) / ivs.length : null;
  const straddle = (atmCall?.mid ?? 0) + (atmPut?.mid ?? 0);
  const expectedMoveAbs = straddle > 0 ? straddle * 0.85 : atmIv && chain.spot > 0 ? chain.spot * atmIv * Math.sqrt(Math.max(1, dte) / 365) : null;
  const expectedMovePct = expectedMoveAbs !== null && chain.spot > 0 ? expectedMoveAbs / chain.spot : null;

  // Max pain: strike minimising total intrinsic payout across all open interest.
  let maxPain: number | null = null;
  let minPayout = Infinity;
  for (const k of strikes) {
    let payout = 0;
    for (const c of slice) {
      if (c.openInterest <= 0) continue;
      const intr = c.kind === "call" ? Math.max(0, k - c.strike) : Math.max(0, c.strike - k);
      payout += intr * c.openInterest;
    }
    if (payout < minPayout) {
      minPayout = payout;
      maxPain = k;
    }
  }

  return {
    dte,
    atmStrike,
    atmIv,
    expectedMoveAbs,
    expectedMovePct,
    putCallVol: callVol > 0 ? putVol / callVol : null,
    putCallOi: callOi > 0 ? putOi / callOi : null,
    maxPain,
  };
}

/** Standard normal CDF for strategy Greeks/T+0 curves. */
function normCdf(x: number): number {
  const s = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly = (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-z * z);
  return 0.5 * (1 + s * (1 - poly));
}

function bsLegPrice(kind: "call" | "put", spot: number, strike: number, years: number, iv: number, r = 0.045): number {
  if (years <= 0 || iv <= 0) return kind === "call" ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
  const st = Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + (r + 0.5 * iv * iv) * years) / (iv * st);
  const d2 = d1 - iv * st;
  const df = Math.exp(-r * years);
  return kind === "call" ? spot * normCdf(d1) - strike * df * normCdf(d2) : strike * df * normCdf(-d2) - spot * normCdf(-d1);
}

/** Computes expiry and T+0 payoff curve (in USD, 100 multiplier per contract) for a multi-leg structure. */
export function evaluateStrategy(legs: readonly OptionLeg[], spot: number, dte = 45) {
  const years = Math.max(1 / 365, dte / 365);
  const netDebit = legs.reduce((sum, l) => sum + (l.side === "buy" ? 1 : -1) * l.premium * l.qty * 100, 0);
  const points: { spot: number; expiryPnl: number; todayPnl: number }[] = [];
  const lo = spot * 0.65;
  const hi = spot * 1.35;
  for (let i = 0; i <= 40; i++) {
    const s = lo + ((hi - lo) * i) / 40;
    let expVal = 0;
    let todayVal = 0;
    for (const l of legs) {
      const dir = l.side === "buy" ? 1 : -1;
      const intr = l.kind === "call" ? Math.max(0, s - l.strike) : Math.max(0, l.strike - s);
      expVal += dir * intr * l.qty * 100;
      todayVal += dir * bsLegPrice(l.kind, s, l.strike, years, l.iv || 0.3) * l.qty * 100;
    }
    points.push({ spot: Number(s.toFixed(2)), expiryPnl: expVal - netDebit, todayPnl: todayVal - netDebit });
  }
  const minPnl = Math.min(...points.map((p) => p.expiryPnl));
  const maxPnl = Math.max(...points.map((p) => p.expiryPnl));
  return { netDebit, minPnl, maxPnl, points };
}
