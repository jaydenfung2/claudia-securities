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
  endDateMs: number | null;
  active: boolean;
  closed: boolean;
  archived: boolean;
  acceptingOrders: boolean;
  resolutionStatus: string | null;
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
  endDateMs: number | null;
  active: boolean;
  closed: boolean;
  archived: boolean;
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

function parseEndDate(raw: unknown): { date: string | null; ms: number | null } {
  if (typeof raw !== "string" || raw.trim() === "") return { date: null, ms: null };
  const s = raw.trim();
  const parsed = Date.parse(s.length === 10 ? `${s}T23:59:59Z` : s);
  return {
    date: s.slice(0, 10),
    ms: Number.isFinite(parsed) ? parsed : null,
  };
}

const DECIDED_STATUSES = new Set(["resolved", "proposed", "disputed"]);

/** True when a single market is still live, accepting orders, and not yet resolved/proposed. */
export function isOpenMarket(m: PolyMarket, nowMs = Date.now()): boolean {
  if (!m.active || m.closed || m.archived || !m.acceptingOrders) return false;
  if (m.resolutionStatus && DECIDED_STATUSES.has(m.resolutionStatus.toLowerCase())) return false;
  if (m.endDateMs !== null && m.endDateMs <= nowMs) return false;
  return true;
}

/**
 * Returns a copy of `ev` containing only open, undecided markets, or null if the event is closed,
 * expired, or its outcome has already been effectively decided (e.g. settled at >= 99.5% or <= 0.5%).
 */
export function filterOpenEvent(ev: PolyEvent, nowMs = Date.now()): PolyEvent | null {
  if (!ev.active || ev.closed || ev.archived) return null;
  if (ev.endDateMs !== null && ev.endDateMs <= nowMs) return null;
  const openMarkets = ev.markets.filter((m) => isOpenMarket(m, nowMs));
  if (openMarkets.length === 0) return null;

  if (openMarkets.length === 1) {
    const p = openMarkets[0]!.yesProb;
    if (p !== null && (p >= 0.995 || p <= 0.005)) return null;
  } else {
    // Multi-outcome event: drop if a winning outcome has already locked in at >= 99.5%.
    const maxYes = Math.max(...openMarkets.map((m) => m.yesProb ?? 0));
    if (maxYes >= 0.995) return null;
  }
  return { ...ev, markets: openMarkets };
}

export function filterOpenEvents(events: readonly PolyEvent[], nowMs = Date.now()): PolyEvent[] {
  const out: PolyEvent[] = [];
  for (const ev of events) {
    const kept = filterOpenEvent(ev, nowMs);
    if (kept) out.push(kept);
  }
  return out;
}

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
  const end = parseEndDate(raw["endDate"] ?? raw["endDateIso"]);
  const rawRes = raw["umaResolutionStatus"];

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
    endDate: end.date,
    endDateMs: end.ms,
    active: raw["active"] !== false,
    closed: raw["closed"] === true,
    archived: raw["archived"] === true,
    acceptingOrders: raw["acceptingOrders"] !== false,
    resolutionStatus: typeof rawRes === "string" && rawRes.trim() !== "" ? rawRes.trim() : null,
  };
}

/** Parses one Gamma API event object into a PolyEvent. */
export function parseEvent(raw: Record<string, unknown>): PolyEvent {
  const rawMarkets = Array.isArray(raw["markets"]) ? (raw["markets"] as Record<string, unknown>[]) : [];
  const rawTags = Array.isArray(raw["tags"]) ? (raw["tags"] as Record<string, unknown>[]) : [];
  const end = parseEndDate(raw["endDate"] ?? raw["endDateIso"]);
  return {
    id: String(raw["id"] ?? ""),
    slug: String(raw["slug"] ?? ""),
    title: String(raw["title"] ?? ""),
    description: String(raw["description"] ?? ""),
    volume: num(raw["volume"]),
    volume24h: num(raw["volume24hr"]),
    liquidity: num(raw["liquidity"]),
    endDate: end.date,
    endDateMs: end.ms,
    active: raw["active"] !== false,
    closed: raw["closed"] === true,
    archived: raw["archived"] === true,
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

/** Converts Polymarket v2 { data: [{ timestamp, price }] } or legacy { history: [{ t, p }] } into daily percentage points. */
export function parseHistory(raw: unknown): ProbPoint[] {
  const obj = raw as { data?: unknown; history?: unknown } | null;
  const rows = Array.isArray(obj?.data) ? obj.data : Array.isArray(obj?.history) ? obj.history : [];
  const byDay = new Map<string, number>();
  for (const pt of rows) {
    const rec = pt as { timestamp?: unknown; price?: unknown; t?: unknown; p?: unknown };
    const t = Number(rec.timestamp ?? rec.t);
    const p = Number(rec.price ?? rec.p);
    if (!Number.isFinite(t) || !Number.isFinite(p)) continue;
    const day = new Date(t * 1000).toISOString().slice(0, 10);
    byDay.set(day, Number((p * 100).toFixed(2)));
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, value]) => ({ date, value }));
}

async function getJson(source: "polymarket-gamma" | "polymarket-clob" | "polymarket-data", path: string): Promise<unknown> {
  const res = await getPlatform().external(source, path);
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Polymarket answered HTTP ${res.status}`);
  }
  return JSON.parse(res.body) as unknown;
}

/** Trending active, undecided Polymarket events ordered by 24h volume. */
export async function fetchTrendingEvents(limit = 30, tagSlug?: string): Promise<PolyEvent[]> {
  const qs = new URLSearchParams({
    active: "true",
    closed: "false",
    archived: "false",
    limit: String(Math.min(100, limit * 2)),
    order: "volume24hr",
    ascending: "false",
  });
  if (tagSlug) qs.set("tag_slug", tagSlug);
  const data = await getJson("polymarket-gamma", `/events?${qs.toString()}`);
  const parsed = Array.isArray(data) ? (data as Record<string, unknown>[]).map(parseEvent) : [];
  return filterOpenEvents(parsed).slice(0, limit);
}

/** Searches open, undecided Polymarket events via Gamma's public-search endpoint. */
export async function searchPolymarketEvents(query: string): Promise<PolyEvent[]> {
  const q = query.trim();
  if (!q) return fetchTrendingEvents(30);
  try {
    const data = (await getJson(
      "polymarket-gamma",
      `/public-search?q=${encodeURIComponent(q)}&limit_per_type=40&events_status=active`,
    )) as { events?: Record<string, unknown>[] };
    if (Array.isArray(data?.events) && data.events.length > 0) {
      const open = filterOpenEvents(data.events.map(parseEvent));
      if (open.length > 0) return open;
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

/** Fetches Polymarket Data API v2 probability history for one outcome token id. */
export async function fetchTokenHistory(tokenId: string, range: "1w" | "1m" | "max" = "1m"): Promise<ProbPoint[]> {
  const qs = new URLSearchParams({ tokenId, interval: range });
  const data = await getJson("polymarket-data", `/v2/prices-history?${qs.toString()}`);
  return parseHistory(data);
}
