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

export interface ExpiryMonthOption {
  label: string;
  value: string;
}

export interface OptionsChain {
  symbol: string;
  spot: number;
  timestamp: string | null;
  source: string;
  expiries: string[];
  monthFilters: ExpiryMonthOption[];
  contracts: OptionContract[];
}

const OCC_RE = /^([A-Z0-9._-]+?)(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;

/** Parses an OCC option symbol like NVDA261218C00150000 into expiry, kind and strike. */
export function parseOccSymbol(sym: string): { expiry: string; kind: "call" | "put"; strike: number } | null {
  const m = OCC_RE.exec(sym.trim().toUpperCase());
  if (!m) return null;
  const expiry = `20${m[2]}-${m[3]}-${m[4]}`;
  const kind = m[5] === "C" ? "call" : "put";
  const strike = Number(m[6]) / 1000;
  return Number.isFinite(strike) && strike > 0 ? { expiry, kind, strike } : null;
}

const numOrNull = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const cleaned = v.replace(/[$,%\s,]/g, "");
    if (cleaned === "" || cleaned === "--" || cleaned === "N/A") return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

const num0 = (v: unknown): number => numOrNull(v) ?? 0;

/** Standard normal CDF (Abramowitz & Stegun). */
function normCdf(x: number): number {
  const s = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly = (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-z * z);
  return 0.5 * (1 + s * (1 - poly));
}

function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

function bsLegPrice(kind: "call" | "put", spot: number, strike: number, years: number, iv: number, r = 0.045): number {
  if (years <= 0 || iv <= 0) return kind === "call" ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
  const st = Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + (r + 0.5 * iv * iv) * years) / (iv * st);
  const d2 = d1 - iv * st;
  const df = Math.exp(-r * years);
  return kind === "call" ? spot * normCdf(d1) - strike * df * normCdf(d2) : strike * df * normCdf(-d2) - spot * normCdf(-d1);
}

/** Computes Black-Scholes Greeks for a European option. */
export function bsGreeks(kind: "call" | "put", spot: number, strike: number, years: number, iv: number, r = 0.045) {
  if (!(spot > 0) || !(strike > 0) || !(years > 0) || !(iv > 0)) {
    return { delta: null, gamma: null, theta: null, vega: null };
  }
  const st = Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + (r + 0.5 * iv * iv) * years) / (iv * st);
  const d2 = d1 - iv * st;
  const pdf = normPdf(d1);
  const df = Math.exp(-r * years);
  const delta = kind === "call" ? normCdf(d1) : normCdf(d1) - 1;
  const gamma = pdf / (spot * iv * st);
  const vega = (spot * pdf * st) / 100;
  const theta =
    kind === "call"
      ? (-(spot * pdf * iv) / (2 * st) - r * strike * df * normCdf(d2)) / 365
      : (-(spot * pdf * iv) / (2 * st) + r * strike * df * normCdf(-d2)) / 365;
  return { delta, gamma, theta, vega };
}

/** Solves Black-Scholes implied volatility from option price via bisection (returns null if below intrinsic). */
export function solveImpliedVol(
  kind: "call" | "put",
  price: number,
  spot: number,
  strike: number,
  years: number,
  r = 0.045,
): number | null {
  if (!(price > 0) || !(spot > 0) || !(strike > 0) || !(years > 0)) return null;
  const df = Math.exp(-r * years);
  const intrinsic = kind === "call" ? Math.max(0, spot - strike * df) : Math.max(0, strike * df - spot);
  if (price <= intrinsic + 1e-4) return null;
  let lo = 0.01;
  let hi = 4.0;
  if (bsLegPrice(kind, spot, strike, years, hi, r) < price) return null;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    const est = bsLegPrice(kind, spot, strike, years, mid, r);
    if (est > price) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

const MONTHS: Record<string, string> = {
  january: "01",
  february: "02",
  march: "03",
  april: "04",
  may: "05",
  june: "06",
  july: "07",
  august: "08",
  september: "09",
  october: "10",
  november: "11",
  december: "12",
};

function parseLongDate(text: string): string | null {
  const m = /^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/.exec(text.trim());
  if (!m) return null;
  const mm = MONTHS[m[1]!.toLowerCase()];
  if (!mm) return null;
  return `${m[3]}-${mm}-${m[2]!.padStart(2, "0")}`;
}

/** Parses Nasdaq public option-chain JSON and computes Black-Scholes IV and Greeks from mid prices. */
export function parseNasdaqChain(symbol: string, raw: unknown, nowMs = Date.now()): OptionsChain {
  const root = (raw as { data?: Record<string, unknown> } | null)?.data ?? {};
  const lastTrade = String(root["lastTrade"] ?? "");
  const spotMatch = /\$([\d,]+\.?\d*)/.exec(lastTrade);
  const spot = spotMatch ? Number(spotMatch[1]!.replace(/,/g, "")) : 0;
  const asOfMatch = /\(AS OF ([^)]+)\)/i.exec(lastTrade);
  const timestamp = asOfMatch?.[1] ?? null;

  const filterRoot = (root["filterlist"] as { fromdate?: { filter?: { label?: string; value?: string }[] } } | undefined)?.fromdate?.filter ?? [];
  const monthFilters: ExpiryMonthOption[] = filterRoot
    .filter((f) => typeof f.label === "string" && typeof f.value === "string" && f.value !== "all")
    .map((f) => ({ label: f.label!, value: f.value! }));

  const tableRows = ((root["table"] as { rows?: Record<string, unknown>[] } | undefined)?.rows ?? []);
  const contracts: OptionContract[] = [];
  const expirySet = new Set<string>();
  let currentExpiry: string | null = null;

  for (const row of tableRows) {
    const grp = typeof row["expirygroup"] === "string" ? row["expirygroup"].trim() : "";
    if (grp) {
      currentExpiry = parseLongDate(grp);
      continue;
    }
    const strike = numOrNull(row["strike"]);
    if (!strike || strike <= 0) continue;

    // Fallback: extract expiry from drillDownURL if expirygroup was absent.
    let expiry = currentExpiry;
    const drill = typeof row["drillDownURL"] === "string" ? row["drillDownURL"] : "";
    const urlDate = /(\d{2})(\d{2})(\d{2})[cp]\d{8}/i.exec(drill);
    if (!expiry && urlDate) expiry = `20${urlDate[1]}-${urlDate[2]}-${urlDate[3]}`;
    if (!expiry) continue;

    expirySet.add(expiry);
    const expMs = Date.parse(`${expiry}T20:00:00Z`);
    const years = Math.max(1 / 365, (expMs - nowMs) / (365 * 86_400_000));

    const addSide = (kind: "call" | "put", prefix: "c_" | "p_") => {
      const bid = num0(row[`${prefix}Bid`]);
      const ask = num0(row[`${prefix}Ask`]);
      const last = num0(row[`${prefix}Last`]);
      const volume = num0(row[`${prefix}Volume`]);
      const openInterest = num0(row[`${prefix}Openinterest`]);
      const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : last || ask || bid;
      if (mid <= 0 && volume === 0 && openInterest === 0) return;

      const iv = spot > 0 ? solveImpliedVol(kind, mid, spot, strike, years) : null;
      const g = iv !== null ? bsGreeks(kind, spot, strike, years, iv) : { delta: null, gamma: null, theta: null, vega: null };
      const occCode = `${symbol.toUpperCase()}${expiry.replace(/-/g, "").slice(2)}${kind === "call" ? "C" : "P"}${String(Math.round(strike * 1000)).padStart(8, "0")}`;
      contracts.push({
        contract: occCode,
        expiry,
        kind,
        strike,
        bid,
        ask,
        mid,
        last,
        volume,
        openInterest,
        iv,
        delta: g.delta,
        gamma: g.gamma,
        theta: g.theta,
        vega: g.vega,
      });
    };

    addSide("call", "c_");
    addSide("put", "p_");
  }

  const expiries = [...expirySet].sort();
  contracts.sort((a, b) => a.expiry.localeCompare(b.expiry) || a.strike - b.strike || a.kind.localeCompare(b.kind));
  return {
    symbol: symbol.toUpperCase(),
    spot,
    timestamp,
    source: "Nasdaq delayed options + Black-Scholes IV/Greeks",
    expiries,
    monthFilters,
    contracts,
  };
}

/** Parses Cboe delayed options JSON response (full multi-expiry chain with exchange IV and Greeks). */
export function parseCboeChain(symbol: string, raw: unknown, nowMs?: number): OptionsChain {
  const root = (raw as { data?: Record<string, unknown>; timestamp?: string } | null) ?? {};
  const data = root.data ?? {};
  const spot = num0(data["current_price"] ?? data["close"] ?? data["last"]);
  const rawOptions = Array.isArray(data["options"]) ? (data["options"] as Record<string, unknown>[]) : [];

  const cleanRoot = symbol.trim().toUpperCase().replace(/^_/, "");
  const allContracts: { root: string; contract: OptionContract }[] = [];
  for (const row of rawOptions) {
    const occ = String(row["option"] ?? "").trim().toUpperCase();
    const m = OCC_RE.exec(occ);
    const parsed = parseOccSymbol(occ);
    if (!parsed || !m) continue;
    const bid = num0(row["bid"]);
    const ask = num0(row["ask"]);
    const last = num0(row["last_trade_price"]);
    const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : last || ask || bid;
    allContracts.push({
      root: m[1]!,
      contract: {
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
      },
    });
  }

  // Prefer standard root contracts (excluding adjusted roots like B1VDA / NVDA1) when available.
  const stdContracts = allContracts.filter((x) => x.root === cleanRoot || (cleanRoot === "SPX" && (x.root === "SPX" || x.root === "SPXW")));
  let contracts = (stdContracts.length > 0 ? stdContracts : allContracts).map((x) => x.contract);

  // Exclude already-expired contracts when future expiries exist (only when nowMs is provided or live fetch).
  if (nowMs !== undefined) {
    const todayIso = new Date(nowMs).toISOString().slice(0, 10);
    const future = contracts.filter((c) => c.expiry >= todayIso);
    if (future.length > 0) contracts = future;
  }

  const expirySet = new Set(contracts.map((c) => c.expiry));
  const expiries = [...expirySet].sort();
  contracts.sort((a, b) => a.expiry.localeCompare(b.expiry) || a.strike - b.strike || a.kind.localeCompare(b.kind));
  return {
    symbol: symbol.toUpperCase(),
    spot,
    timestamp: typeof root.timestamp === "string" ? root.timestamp : null,
    source: "Cboe delayed options",
    expiries,
    monthFilters: [],
    contracts,
  };
}

/** Fetches delayed US equity, ETF, or index options chain from Cboe public JSON API. */
export async function fetchOptionsChain(symbol: string): Promise<OptionsChain> {
  const clean = symbol.trim().toUpperCase().replace(/[^A-Z0-9._-]/g, "");
  if (!clean) throw new Error("Ticker symbol is required.");
  const platform = getPlatform();
  const candidates = clean.startsWith("_") ? [clean] : [clean, `_${clean}`];
  for (const cand of candidates) {
    const res = await platform.external("cboe", `/api/global/delayed_quotes/options/${encodeURIComponent(cand)}.json`);
    if (res.status >= 200 && res.status < 300) {
      try {
        const chain = parseCboeChain(clean, JSON.parse(res.body), Date.now());
        if (chain.contracts.length > 0) return chain;
      } catch {
        // try next candidate
      }
    }
  }
  throw new Error(`No US options chain available from Cboe for ${clean}.`);
}

export const fetchCboeChain = fetchOptionsChain;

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

export interface StraddleRow {
  strike: number;
  call: OptionContract | null;
  put: OptionContract | null;
}

/** Pairs calls and puts into strike-aligned straddle rows (sorted ascending by strike). */
export function pairStraddleRows(contracts: readonly OptionContract[]): StraddleRow[] {
  const byStrike = new Map<number, StraddleRow>();
  for (const c of contracts) {
    let row = byStrike.get(c.strike);
    if (!row) {
      row = { strike: c.strike, call: null, put: null };
      byStrike.set(c.strike, row);
    }
    if (c.kind === "call") row.call = c;
    else row.put = c;
  }
  return [...byStrike.values()].sort((a, b) => a.strike - b.strike);
}

export interface CalcSeed {
  ticker: string;
  spot: number;
  dte: number;
  leg: OptionLeg;
  label: string;
}

let pendingCalcSeed: CalcSeed | null = null;

/** Stashes a clicked contract from the chain so Strategy Calc opens pre-filled with it. */
export function setPendingCalcSeed(seed: CalcSeed): void {
  pendingCalcSeed = seed;
}

export function takePendingCalcSeed(ticker: string): CalcSeed | null {
  if (!pendingCalcSeed || pendingCalcSeed.ticker.toUpperCase() !== ticker.toUpperCase()) return null;
  const seed = pendingCalcSeed;
  pendingCalcSeed = null;
  return seed;
}
