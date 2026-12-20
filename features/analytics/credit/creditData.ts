import type { Bar } from "@shared/api";
import { getPlatform } from "@shared/platform";

export interface CreditEtfDef {
  symbol: string;
  name: string;
  bucket: "Credit" | "Rates" | "Inflation";
}

export const CREDIT_ETFS: readonly CreditEtfDef[] = [
  { symbol: "HYG", name: "iShares USD High Yield Corp", bucket: "Credit" },
  { symbol: "JNK", name: "SPDR Bloomberg High Yield", bucket: "Credit" },
  { symbol: "LQD", name: "iShares USD Inv Grade Corp", bucket: "Credit" },
  { symbol: "TLT", name: "iShares 20+ Year Treasury", bucket: "Rates" },
  { symbol: "IEF", name: "iShares 7-10 Year Treasury", bucket: "Rates" },
  { symbol: "SHY", name: "iShares 1-3 Year Treasury", bucket: "Rates" },
  { symbol: "TIP", name: "iShares TIPS Bond", bucket: "Inflation" },
];

export interface YahooChartParsed {
  symbol: string;
  currency: string;
  bars: Bar[];
  regularMarketPrice: number | null;
  previousClose: number | null;
}

interface YahooChartPayload {
  chart?: {
    result?: Array<{
      meta?: {
        symbol?: string;
        currency?: string;
        regularMarketPrice?: number;
        previousClose?: number;
        chartPreviousClose?: number;
      };
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>;
          high?: Array<number | null>;
          low?: Array<number | null>;
          close?: Array<number | null>;
          volume?: Array<number | null>;
        }>;
      };
    }> | null;
  };
}

/** Pure parser for Yahoo Finance v8 chart JSON payloads. */
export function parseYahooChart(raw: unknown): YahooChartParsed | null {
  const payload = raw as YahooChartPayload | null;
  const hit = payload?.chart?.result?.[0];
  if (!hit) return null;
  const timestamps = hit.timestamp ?? [];
  const q = hit.indicators?.quote?.[0];
  const byDate = new Map<string, Bar>();
  if (q && timestamps.length > 0) {
    for (let i = 0; i < timestamps.length; i++) {
      const ts = timestamps[i];
      const c = q.close?.[i];
      if (typeof ts !== "number" || !Number.isFinite(ts) || typeof c !== "number" || !Number.isFinite(c) || c <= 0) continue;
      const date = new Date(ts * 1000).toISOString().slice(0, 10);
      const o = typeof q.open?.[i] === "number" && Number.isFinite(q.open[i]) ? (q.open[i] as number) : c;
      const h = typeof q.high?.[i] === "number" && Number.isFinite(q.high[i]) ? (q.high[i] as number) : Math.max(o, c);
      const l = typeof q.low?.[i] === "number" && Number.isFinite(q.low[i]) ? (q.low[i] as number) : Math.min(o, c);
      const v = typeof q.volume?.[i] === "number" && Number.isFinite(q.volume[i]) ? (q.volume[i] as number) : null;
      byDate.set(date, { date, open: o, high: h, low: l, close: c, volume: v });
    }
  }
  const bars = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const rawPrice = hit.meta?.regularMarketPrice;
  const rawPrev = hit.meta?.previousClose ?? hit.meta?.chartPreviousClose;
  return {
    symbol: hit.meta?.symbol ?? "",
    currency: hit.meta?.currency === "GBp" ? "GBX" : (hit.meta?.currency ?? "USD").toUpperCase(),
    bars,
    regularMarketPrice: typeof rawPrice === "number" && Number.isFinite(rawPrice) ? rawPrice : bars.at(-1)?.close ?? null,
    previousClose: typeof rawPrev === "number" && Number.isFinite(rawPrev) ? rawPrev : bars.length >= 2 ? bars[bars.length - 2]!.close : null,
  };
}

export interface HorizonStats {
  last: number;
  ret1d: number | null;
  ret1w: number | null;
  ret1m: number | null;
  ret3m: number | null;
  retYtd: number | null;
  ret1y: number | null;
  vol20d: number | null;
  vol60d: number | null;
}

function pctChange(cur: number, prev: number | undefined | null): number | null {
  if (prev === undefined || prev === null || !Number.isFinite(prev) || prev <= 0) return null;
  return ((cur / prev) - 1) * 100;
}

function barCloseAtOffset(bars: readonly Bar[], tradingDaysBack: number): number | null {
  const idx = bars.length - 1 - tradingDaysBack;
  return idx >= 0 ? bars[idx]!.close : null;
}

function annualisedVolPct(bars: readonly Bar[], window: number): number | null {
  if (bars.length <= window) return null;
  const slice = bars.slice(bars.length - 1 - window);
  const rets: number[] = [];
  for (let i = 1; i < slice.length; i++) {
    const a = slice[i - 1]!.close;
    const b = slice[i]!.close;
    if (a > 0 && b > 0) rets.push(Math.log(b / a));
  }
  if (rets.length < 2) return null;
  const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
  const varSum = rets.reduce((s, x) => s + (x - mean) * (x - mean), 0);
  const sd = Math.sqrt(varSum / (rets.length - 1));
  return sd * Math.sqrt(252) * 100;
}

export function computeHorizonStats(bars: readonly Bar[]): HorizonStats | null {
  if (bars.length === 0) return null;
  const lastBar = bars[bars.length - 1]!;
  const last = lastBar.close;
  const curYear = lastBar.date.slice(0, 4);
  // Last bar strictly before current year, else first bar of current year.
  let ytdRef: number | null = null;
  for (let i = bars.length - 1; i >= 0; i--) {
    if (bars[i]!.date.slice(0, 4) < curYear) {
      ytdRef = bars[i]!.close;
      break;
    }
  }
  if (ytdRef === null) {
    const firstCur = bars.find((b) => b.date.slice(0, 4) === curYear);
    if (firstCur && firstCur.date !== lastBar.date) ytdRef = firstCur.close;
  }

  return {
    last,
    ret1d: pctChange(last, barCloseAtOffset(bars, 1)),
    ret1w: pctChange(last, barCloseAtOffset(bars, 5)),
    ret1m: pctChange(last, barCloseAtOffset(bars, 21)),
    ret3m: pctChange(last, barCloseAtOffset(bars, 63)),
    retYtd: pctChange(last, ytdRef),
    ret1y: pctChange(last, barCloseAtOffset(bars, 252)),
    vol20d: annualisedVolPct(bars, 20),
    vol60d: annualisedVolPct(bars, 60),
  };
}

const TTL_MS = 10 * 60_000;
const yahooCache = new Map<string, { at: number; parsed: YahooChartParsed }>();

export function clearCreditCache(): void {
  yahooCache.clear();
}

/** Fetches Yahoo Finance daily bars through the platform external bridge. */
export async function fetchCreditYahoo(symbol: string, range = "2y"): Promise<YahooChartParsed | null> {
  const key = `${symbol.toUpperCase()}|${range}`;
  const hit = yahooCache.get(key);
  if (hit && Date.now() - hit.at <= TTL_MS) return hit.parsed;
  const res = await getPlatform().external(
    "yahoo",
    `/v8/finance/chart/${encodeURIComponent(symbol)}?range=${encodeURIComponent(range)}&interval=1d`,
  );
  if (res.status < 200 || res.status >= 300) return null;
  const parsed = parseYahooChart(JSON.parse(res.body));
  if (parsed && parsed.bars.length > 0) yahooCache.set(key, { at: Date.now(), parsed });
  return parsed;
}

export interface FredOasItem {
  id: "BAMLC0A0CM" | "BAMLH0A0HYM2";
  label: string;
  valuePct: number;
  prevPct: number | null;
  date: string | null;
}

/** Optional FRED IG/HY OAS loader; silently returns empty when unkeyed or unavailable. */
export async function fetchFredOas(): Promise<FredOasItem[]> {
  try {
    const platform = getPlatform();
    const status = await platform.externalStatus().catch(() => ({ twelvedata: false, fred: false }));
    if (!status.fred) return [];
    const defs: Array<{ id: FredOasItem["id"]; label: string }> = [
      { id: "BAMLC0A0CM", label: "US IG OAS (ICE BofA)" },
      { id: "BAMLH0A0HYM2", label: "US HY OAS (ICE BofA)" },
    ];
    const results = await Promise.all(
      defs.map(async (d): Promise<FredOasItem | null> => {
        try {
          const res = await platform.external(
            "fred",
            `/fred/series/observations?series_id=${d.id}&sort_order=desc&limit=10&file_type=json`,
          );
          if (res.status < 200 || res.status >= 300) return null;
          const json = JSON.parse(res.body) as { observations?: Array<{ date?: string; value?: string }> };
          const obs = (json.observations ?? []).filter(
            (o) => o.value !== undefined && o.value !== "." && Number.isFinite(Number(o.value)),
          );
          if (obs.length === 0) return null;
          return {
            id: d.id,
            label: d.label,
            valuePct: Number(obs[0]!.value),
            prevPct: obs[1] ? Number(obs[1]!.value) : null,
            date: obs[0]!.date ?? null,
          };
        } catch {
          return null;
        }
      }),
    );
    return results.filter((x): x is FredOasItem => x !== null);
  } catch {
    return [];
  }
}

export const FRONT_END_TENORS = [
  { col: "1 Mo", label: "1M", years: 1 / 12 },
  { col: "3 Mo", label: "3M", years: 0.25 },
  { col: "6 Mo", label: "6M", years: 0.5 },
  { col: "1 Yr", label: "1Y", years: 1 },
  { col: "2 Yr", label: "2Y", years: 2 },
] as const;

export interface TreasuryFrontRow {
  date: string;
  rates: Partial<Record<"1M" | "3M" | "6M" | "1Y" | "2Y", number>>;
}

/** Parses US Treasury daily yield curve CSV (front-end 1M..2Y, newest first). */
export function parseTreasuryFrontCsv(csv: string): TreasuryFrontRow[] {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) return [];
  const headers = lines[0]!.split(",").map((h) => h.replace(/^"|"$/g, "").trim());
  const dateIdx = headers.findIndex((h) => h.toLowerCase() === "date");
  if (dateIdx < 0) return [];
  const colMap = FRONT_END_TENORS.map((t) => ({
    label: t.label,
    idx: headers.findIndex((h) => h.toLowerCase() === t.col.toLowerCase()),
  })).filter((c) => c.idx >= 0);

  const out: TreasuryFrontRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i]!.split(",").map((c) => c.replace(/^"|"$/g, "").trim());
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(cells[dateIdx] ?? "");
    if (!m) continue;
    const date = `${m[3]}-${m[1]}-${m[2]}`;
    const rates: TreasuryFrontRow["rates"] = {};
    for (const c of colMap) {
      const n = Number(cells[c.idx]);
      if (Number.isFinite(n) && n > 0) rates[c.label] = n;
    }
    if (Object.keys(rates).length > 0) out.push({ date, rates });
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

export async function fetchFrontEndTreasury(year = new Date().getUTCFullYear()): Promise<TreasuryFrontRow[]> {
  const platform = getPlatform();
  for (const y of [year, year - 1]) {
    const path = `/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${y}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${y}&page&_format=csv`;
    const res = await platform.external("treasury", path);
    if (res.status >= 200 && res.status < 300) {
      const rows = parseTreasuryFrontCsv(res.body);
      if (rows.length > 0) return rows;
    }
  }
  return [];
}

export type CentralBank = "Fed" | "ECB" | "BoE" | "Other";

export interface RatePathMarket {
  eventId: string;
  eventSlug: string;
  eventTitle: string;
  marketId: string;
  question: string;
  centralBank: CentralBank;
  yesProbPct: number | null;
  volume24h: number;
  volume: number;
  endDate: string | null;
  url: string;
}

function classifyBank(text: string): CentralBank {
  const lower = text.toLowerCase();
  if (/\b(fed|fomc|federal reserve|powell)\b/.test(lower)) return "Fed";
  if (/\b(ecb|european central bank|lagarde)\b/.test(lower)) return "ECB";
  if (/\b(boe|bank of england|bailey|mpc)\b/.test(lower)) return "BoE";
  return "Other";
}

function parseJsonArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      return [];
    }
  }
  return [];
}

const RATE_KEYWORDS = /\b(fed|fomc|ecb|boe|bank of england|federal reserve|european central bank|interest rate|rate cut|rate hike|bps|basis point)\b/i;

/** Pure parser converting Gamma public-search/events payloads into central bank rate markets. */
export function parsePolyRateMarkets(rawEvents: unknown[], nowMs = Date.now()): RatePathMarket[] {
  const seen = new Set<string>();
  const out: RatePathMarket[] = [];
  for (const item of rawEvents) {
    const ev = item as Record<string, unknown>;
    if (!ev || ev["active"] === false || ev["closed"] === true || ev["archived"] === true) continue;
    const eventTitle = String(ev["title"] ?? "");
    const eventSlug = String(ev["slug"] ?? "");
    const eventId = String(ev["id"] ?? eventSlug);
    const markets = Array.isArray(ev["markets"]) ? (ev["markets"] as Record<string, unknown>[]) : [];
    for (const m of markets) {
      if (m["active"] === false || m["closed"] === true || m["archived"] === true || m["acceptingOrders"] === false) continue;
      const question = String(m["question"] ?? m["groupItemTitle"] ?? "");
      const combined = `${eventTitle} ${question}`;
      if (!RATE_KEYWORDS.test(combined)) continue;
      const endRaw = typeof m["endDate"] === "string" ? m["endDate"] : typeof ev["endDate"] === "string" ? ev["endDate"] : null;
      if (endRaw) {
        const ms = Date.parse(endRaw.length === 10 ? `${endRaw}T23:59:59Z` : endRaw);
        if (Number.isFinite(ms) && ms <= nowMs) continue;
      }
      const marketId = String(m["id"] ?? `${eventId}:${question}`);
      if (seen.has(marketId)) continue;
      seen.add(marketId);

      const labels = parseJsonArray(m["outcomes"]);
      const prices = parseJsonArray(m["outcomePrices"]).map(Number);
      const yesIdx = labels.findIndex((l) => l.toLowerCase() === "yes");
      const rawProb = yesIdx >= 0 ? prices[yesIdx] : prices[0];
      const yesProbPct = rawProb !== undefined && Number.isFinite(rawProb) ? rawProb * 100 : null;
      const vol24 = Number(m["volume24hr"] ?? ev["volume24hr"] ?? 0);
      const vol = Number(m["volumeNum"] ?? m["volume"] ?? ev["volume"] ?? 0);
      out.push({
        eventId,
        eventSlug,
        eventTitle,
        marketId,
        question: question || eventTitle,
        centralBank: classifyBank(combined),
        yesProbPct,
        volume24h: Number.isFinite(vol24) ? vol24 : 0,
        volume: Number.isFinite(vol) ? vol : 0,
        endDate: endRaw ? endRaw.slice(0, 10) : null,
        url: eventSlug ? `https://polymarket.com/event/${encodeURIComponent(eventSlug)}` : "https://polymarket.com",
      });
    }
  }
  const order: Record<CentralBank, number> = { Fed: 0, ECB: 1, BoE: 2, Other: 3 };
  return out.sort(
    (a, b) =>
      order[a.centralBank] - order[b.centralBank] ||
      (a.endDate ?? "9999").localeCompare(b.endDate ?? "9999") ||
      b.volume - a.volume,
  );
}

/** Searches live Polymarket Gamma rate decision markets for Fed, ECB, and BoE. */
export async function fetchCentralBankRateMarkets(): Promise<RatePathMarket[]> {
  const queries = ["Fed rate", "ECB rate", "interest rate"];
  const platform = getPlatform();
  const batches = await Promise.allSettled(
    queries.map(async (q) => {
      const res = await platform.external(
        "polymarket-gamma",
        `/public-search?q=${encodeURIComponent(q)}&limit_per_type=25&events_status=active`,
      );
      if (res.status < 200 || res.status >= 300) return [];
      const data = JSON.parse(res.body) as { events?: unknown[] };
      return Array.isArray(data.events) ? data.events : [];
    }),
  );
  const allEvents: unknown[] = [];
  for (const b of batches) {
    if (b.status === "fulfilled") allEvents.push(...b.value);
  }
  return parsePolyRateMarkets(allEvents);
}
