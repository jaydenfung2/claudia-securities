import { getPlatform } from "@shared/platform";

export interface PolyOutcome {
  label: string;
  prob: number;
  tokenId: string | null;
}

export interface PolyMarket {
  id: string;
  question: string;
  slug: string;
  outcomes: PolyOutcome[];
  yesProb: number | null;
  noProb: number | null;
  yesTokenId: string | null;
  volume: number;
  volume24h: number;
  liquidity: number;
  endDate: string | null;
  active: boolean;
  closed: boolean;
}

export interface PolyEvent {
  id: string;
  slug: string;
  title: string;
  description: string;
  volume: number;
  volume24h: number;
  liquidity: number;
  endDate: string | null;
  tags: string[];
  markets: PolyMarket[];
}

export interface ProbPoint {
  date: string;
  value: number;
}

function parseJsonArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((v) => String(v));
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return parsed.map((v) => String(v));
    } catch {
      return [];
    }
  }
  return [];
}

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};

/** Parses one Gamma API market object into a clean PolyMarket. */
export function parseMarket(raw: Record<string, unknown>): PolyMarket {
  const labels = parseJsonArray(raw["outcomes"]);
  const prices = parseJsonArray(raw["outcomePrices"]).map((s) => Number(s));
  const tokens = parseJsonArray(raw["clobTokenIds"]);
  const outcomes: PolyOutcome[] = labels.map((label, i) => ({
    label,
    prob: Number.isFinite(prices[i]) ? (prices[i] as number) : 0,
    tokenId: tokens[i] ?? null,
  }));
  const yesIdx = outcomes.findIndex((o) => o.label.toLowerCase() === "yes");
  const noIdx = outcomes.findIndex((o) => o.label.toLowerCase() === "no");
  const primary = yesIdx >= 0 ? outcomes[yesIdx] : outcomes[0];
  const secondary = noIdx >= 0 ? outcomes[noIdx] : outcomes[1];

  return {
    id: String(raw["id"] ?? ""),
    question: String(raw["question"] ?? raw["groupItemTitle"] ?? ""),
    slug: String(raw["slug"] ?? ""),
    outcomes,
    yesProb: primary ? primary.prob : null,
    noProb: secondary ? secondary.prob : null,
    yesTokenId: primary?.tokenId ?? null,
    volume: num(raw["volumeNum"] ?? raw["volume"]),
    volume24h: num(raw["volume24hr"]),
    liquidity: num(raw["liquidityNum"] ?? raw["liquidity"]),
    endDate: typeof raw["endDate"] === "string" ? raw["endDate"].slice(0, 10) : null,
    active: raw["active"] !== false,
    closed: raw["closed"] === true,
  };
}

/** Parses one Gamma API event object into a PolyEvent. */
export function parseEvent(raw: Record<string, unknown>): PolyEvent {
  const rawMarkets = Array.isArray(raw["markets"]) ? (raw["markets"] as Record<string, unknown>[]) : [];
  const rawTags = Array.isArray(raw["tags"]) ? (raw["tags"] as Record<string, unknown>[]) : [];
  return {
    id: String(raw["id"] ?? ""),
    slug: String(raw["slug"] ?? ""),
    title: String(raw["title"] ?? ""),
    description: String(raw["description"] ?? ""),
    volume: num(raw["volume"]),
    volume24h: num(raw["volume24hr"]),
    liquidity: num(raw["liquidity"]),
    endDate: typeof raw["endDate"] === "string" ? raw["endDate"].slice(0, 10) : null,
    tags: rawTags.map((t) => String(t["label"] ?? t["slug"] ?? "")).filter(Boolean),
    markets: rawMarkets.map(parseMarket).filter((m) => m.question !== ""),
  };
}

/** Implied decimal payoff multiple for a YES or NO share at probability p (0..1). */
export function impliedMultiple(prob: number | null): number | null {
  if (prob === null || !(prob > 0.001 && prob < 1)) return null;
  return 1 / prob;
}

/** Formats USD dollar volume compactly (e.g. $12.4M, $840K). */
export function fmtUsdCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "$0";
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

export function fmtProb(p: number | null): string {
  if (p === null || !Number.isFinite(p)) return "n/a";
  return `${(p * 100).toFixed(1)}%`;
}

/** Converts CLOB history [{ t: unixSec, p: 0..1 }] into daily-keyed percentage points for PriceChart. */
export function parseHistory(raw: unknown): ProbPoint[] {
  const hist = (raw as { history?: unknown } | null)?.history;
  if (!Array.isArray(hist)) return [];
  const byDay = new Map<string, number>();
  for (const pt of hist) {
    const t = Number((pt as { t?: unknown }).t);
    const p = Number((pt as { p?: unknown }).p);
    if (!Number.isFinite(t) || !Number.isFinite(p)) continue;
    const day = new Date(t * 1000).toISOString().slice(0, 10);
    byDay.set(day, Number((p * 100).toFixed(2)));
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, value]) => ({ date, value }));
}

async function getJson(source: "polymarket-gamma" | "polymarket-clob", path: string): Promise<unknown> {
  const res = await getPlatform().external(source, path);
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Polymarket answered HTTP ${res.status}`);
  }
  return JSON.parse(res.body) as unknown;
}

/** Trending active Polymarket events ordered by 24h volume. */
export async function fetchTrendingEvents(limit = 30, tagSlug?: string): Promise<PolyEvent[]> {
  const qs = new URLSearchParams({
    active: "true",
    closed: "false",
    limit: String(limit),
    order: "volume24hr",
    ascending: "false",
  });
  if (tagSlug) qs.set("tag_slug", tagSlug);
  const data = await getJson("polymarket-gamma", `/events?${qs.toString()}`);
  return Array.isArray(data) ? (data as Record<string, unknown>[]).map(parseEvent) : [];
}

/** Searches Polymarket events via Gamma's public-search endpoint, falling back to client-filtered active events. */
export async function searchPolymarketEvents(query: string): Promise<PolyEvent[]> {
  const q = query.trim();
  if (!q) return fetchTrendingEvents(30);
  try {
    const data = (await getJson("polymarket-gamma", `/public-search?q=${encodeURIComponent(q)}&limit_per_type=25`)) as {
      events?: Record<string, unknown>[];
    };
    if (Array.isArray(data?.events) && data.events.length > 0) {
      return data.events.map(parseEvent);
    }
  } catch {
    // Fall back to filtering top active events locally.
  }
  const active = await fetchTrendingEvents(100);
  const low = q.toLowerCase();
  return active.filter(
    (e) =>
      e.title.toLowerCase().includes(low) ||
      e.description.toLowerCase().includes(low) ||
      e.tags.some((t) => t.toLowerCase().includes(low)) ||
      e.markets.some((m) => m.question.toLowerCase().includes(low)),
  );
}

/** Fetches one Polymarket event by slug. */
export async function fetchEventBySlug(slug: string): Promise<PolyEvent | null> {
  const data = await getJson("polymarket-gamma", `/events?slug=${encodeURIComponent(slug)}`);
  if (Array.isArray(data) && data.length > 0) return parseEvent(data[0] as Record<string, unknown>);
  return null;
}

/** Fetches CLOB probability history for one outcome token id. */
export async function fetchTokenHistory(tokenId: string, range: "1w" | "1m" | "max" = "1m"): Promise<ProbPoint[]> {
  const qs = new URLSearchParams({ market: tokenId, interval: range, fidelity: range === "1w" ? "60" : "720" });
  const data = await getJson("polymarket-clob", `/prices-history?${qs.toString()}`);
  return parseHistory(data);
}
