import { formatDecimal, mul, parseDecimal, sign } from "../../../shared/decimal";
import {
  ProviderError,
  type BatchResult,
  type FxRequest,
  type MarketProvider,
  type ProviderFxRate,
  type ProviderMatch,
  type ProviderQuote,
  type QuoteRequest,
} from "./types";

const BASE_URL = "https://api.twelvedata.com";
const MAX_SEARCH_RESULTS = 25;

/** MIC -> Twelve Data exchange name, for the SYMBOL:EXCHANGE form. US listings use the plain symbol. */
const MIC_TO_EXCHANGE: Readonly<Record<string, string>> = { XLON: "LSE" };
const US_MICS: ReadonlySet<string> = new Set(["XNAS", "XNYS", "ARCX", "XASE", "BATS"]);
/**
 * Market-segment MICs Twelve Data reports, mapped to the operating MIC we store. Nasdaq stocks come
 * back as XNGS (Global Select), XNMS (Global Market) or XNCM (Capital Market), never XNAS.
 */
const SEGMENT_TO_MIC: Readonly<Record<string, string>> = { XNGS: "XNAS", XNMS: "XNAS", XNCM: "XNAS" };
export const operatingMic = (mic: string): string => SEGMENT_TO_MIC[mic] ?? mic;

export interface TwelveDataOptions {
  apiKey: string;
  /** Injected in tests. Defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  /** MICs with live prices on the plan (search livePrices). Search also keeps XLON. */
  pricedMics?: ReadonlySet<string>;
  now?: () => Date;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** "GBp" (pence) and "GBX" both become "GBX". Anything else is upper-cased. */
export function normaliseCurrency(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const c = raw.trim();
  if (c === "GBp" || c.toUpperCase() === "GBX") return "GBX";
  return /^[A-Za-z]{3}$/.test(c) ? c.toUpperCase() : null;
}

/** Provider symbol for a security, or null when this adapter does not know the exchange. */
export function providerSymbol(symbol: string, mic: string): string | null {
  if (US_MICS.has(mic)) return symbol;
  const exchange = MIC_TO_EXCHANGE[mic];
  return exchange ? `${symbol}:${exchange}` : null;
}

/** Whole-call failure from an error body or HTTP status. */
function failure(code: number): ProviderError {
  if (code === 429) return new ProviderError("rate_limited", "Twelve Data rate limit reached.");
  if (code === 401 || code === 403) return new ProviderError("auth", "Twelve Data rejected the request (key or plan).");
  return new ProviderError("failed", "Twelve Data request failed.");
}

const isErrorBody = (o: Json): boolean => o["status"] === "error" || (typeof o["code"] === "number" && !("symbol" in o));
const errorCode = (o: Json): number => (typeof o["code"] === "number" ? o["code"] : 500);

/** A symbol-level error object inside an answer. */
function itemError(o: Json): ProviderError {
  const code = errorCode(o);
  if (code === 400 || code === 404) return new ProviderError("not_found", "Twelve Data does not know this symbol.");
  return failure(code);
}

/**
 * Splits a quote or exchange_rate answer into one value per requested symbol string.
 * Handles a single-symbol answer (the object itself) and a multi-symbol answer (keyed by the
 * requested string, falling back to the `symbol` field). Items that are error objects or missing
 * become ProviderErrors. A top-level error throws, except 400/404 on a one-symbol request.
 */
function splitBatch(body: unknown, requested: string[]): Map<string, Json | ProviderError> {
  const out = new Map<string, Json | ProviderError>();
  if (!isObject(body)) throw new ProviderError("failed", "Twelve Data sent an unreadable answer.");
  if (isErrorBody(body)) {
    const code = errorCode(body);
    if (requested.length === 1 && (code === 400 || code === 404)) {
      out.set(requested[0] as string, itemError(body));
      return out;
    }
    throw failure(code);
  }
  const single = typeof body["symbol"] === "string";
  const items = single ? [body] : Object.values(body).filter(isObject);
  for (const req of requested) {
    let found: Json | undefined;
    if (single && requested.length === 1) found = body;
    else if (!single && isObject(body[req])) found = body[req];
    else {
      const bare = req.split(":")[0];
      found = items.find((i) => i["symbol"] === req) ?? items.find((i) => i["symbol"] === bare);
    }
    out.set(req, found ? (isErrorBody(found) ? itemError(found) : found) : new ProviderError("failed", "Twelve Data left this symbol out."));
  }
  return out;
}

function decimalText(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  try {
    const text = String(v).trim();
    parseDecimal(text);
    return text;
  } catch {
    return null;
  }
}

const HUNDRED = parseDecimal("100");
const times100 = (text: string): string => formatDecimal(mul(parseDecimal(text), HUNDRED));
const positive = (text: string | null): text is string => text !== null && sign(parseDecimal(text)) > 0;

function unixToIso(v: unknown): string | null {
  const n = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
}

export class TwelveDataProvider implements MarketProvider {
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly pricedMics: ReadonlySet<string>;
  private readonly now: () => Date;

  constructor(opts: TwelveDataOptions) {
    this.apiKey = opts.apiKey;
    this.fetchFn = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.pricedMics = opts.pricedMics ?? US_MICS;
    this.now = opts.now ?? (() => new Date());
  }

  /** GETs a path and parses JSON. Never puts the URL, the key or provider text into an error. */
  private async get(path: string, params: Record<string, string>): Promise<unknown> {
    const url = new URL(path, BASE_URL);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set("apikey", this.apiKey);
    let res: Response;
    try {
      res = await this.fetchFn(url.toString(), { headers: { Accept: "application/json" } });
    } catch {
      throw new ProviderError("failed", "Could not reach Twelve Data.");
    }
    if (res.status === 429 || res.status === 401 || res.status === 403) throw failure(res.status);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new ProviderError("failed", "Twelve Data sent an unreadable answer.");
    }
    if (!res.ok && !(isObject(body) && isErrorBody(body))) throw failure(res.status);
    return body;
  }

  async search(query: string): Promise<{ matches: ProviderMatch[]; credits: number }> {
    const body = await this.get("/symbol_search", { symbol: query, outputsize: "30", show_plan: "true" });
    if (!isObject(body)) throw new ProviderError("failed", "Twelve Data sent an unreadable answer.");
    if (isErrorBody(body)) throw failure(errorCode(body));
    const rows = Array.isArray(body["data"]) ? body["data"] : [];
    const keep = new Set([...this.pricedMics, "XLON"]);
    const seen = new Set<string>();
    const matches: ProviderMatch[] = [];
    for (const row of rows) {
      if (!isObject(row)) continue;
      const type = row["instrument_type"];
      const assetClass = type === "Common Stock" ? "equity" : type === "ETF" ? "etf" : null;
      const mic = operatingMic(typeof row["mic_code"] === "string" ? row["mic_code"].trim().toUpperCase() : "");
      const symbol = typeof row["symbol"] === "string" ? row["symbol"].trim().toUpperCase() : "";
      const currency = normaliseCurrency(row["currency"]);
      if (!assetClass || !keep.has(mic) || !symbol || !currency) continue;
      const dedupe = `${symbol}|${mic}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      matches.push({
        symbol,
        name: typeof row["instrument_name"] === "string" ? row["instrument_name"] : symbol,
        exchange: mic,
        currency,
        assetClass,
        country: typeof row["country"] === "string" && row["country"] !== "" ? row["country"] : null,
        livePrices: this.pricedMics.has(mic),
      });
      if (matches.length >= MAX_SEARCH_RESULTS) break;
    }
    return { matches, credits: 1 };
  }

  async quotes(requests: QuoteRequest[]): Promise<BatchResult<ProviderQuote>> {
    const results = new Map<string, ProviderQuote | ProviderError>();
    const sent: { req: QuoteRequest; sym: string }[] = [];
    for (const req of requests) {
      const sym = providerSymbol(req.symbol, req.mic);
      if (sym) sent.push({ req, sym });
      else results.set(req.key, new ProviderError("not_found", "Twelve Data exchange is not supported."));
    }
    if (sent.length === 0) return { results, credits: 0 };

    const syms = [...new Set(sent.map((s) => s.sym))];
    const body = await this.get("/quote", { symbol: syms.join(",") });
    const split = splitBatch(body, syms);
    for (const { req, sym } of sent) {
      const item = split.get(sym);
      results.set(req.key, item instanceof ProviderError || item === undefined ? (item ?? failure(500)) : this.parseQuote(item, req));
    }
    return { results, credits: syms.length };
  }

  private parseQuote(q: Json, req: QuoteRequest): ProviderQuote | ProviderError {
    let price = decimalText(q["close"]);
    let previousClose = decimalText(q["previous_close"]);
    if (!positive(price)) return new ProviderError("failed", "Twelve Data sent no usable price.");
    if (previousClose !== null && !positive(previousClose)) previousClose = null;
    let currency = normaliseCurrency(q["currency"]) ?? req.currency;
    // A London security is stored in pence (GBX). If the provider quotes it in pounds ("GBP"),
    // convert to pence so the price matches the security's currency.
    if (req.currency === "GBX" && currency === "GBP") {
      price = times100(price);
      if (previousClose !== null) previousClose = times100(previousClose);
      currency = "GBX";
    }
    const datetime = typeof q["datetime"] === "string" ? /^\d{4}-\d{2}-\d{2}/.exec(q["datetime"])?.[0] : undefined;
    const asOf = unixToIso(q["timestamp"]) ?? (datetime ? `${datetime}T00:00:00Z` : this.now().toISOString());
    const open = q["is_market_open"];
    const marketOpen = open === true || open === "true" ? true : open === false || open === "false" ? false : null;
    return { price, previousClose, currency, asOf, marketOpen };
  }

  async fx(requests: FxRequest[]): Promise<BatchResult<ProviderFxRate>> {
    const results = new Map<string, ProviderFxRate | ProviderError>();
    if (requests.length === 0) return { results, credits: 0 };
    const pairs = [...new Set(requests.map((r) => `${r.from}/${r.to}`))];
    const body = await this.get("/exchange_rate", { symbol: pairs.join(",") });
    const split = splitBatch(body, pairs);
    for (const req of requests) {
      const item = split.get(`${req.from}/${req.to}`);
      if (item === undefined || item instanceof ProviderError) {
        results.set(req.key, item ?? failure(500));
        continue;
      }
      const rate = decimalText(item["rate"]);
      results.set(
        req.key,
        positive(rate)
          ? { rate: formatDecimal(parseDecimal(rate)), asOf: unixToIso(item["timestamp"]) ?? this.now().toISOString() }
          : new ProviderError("failed", "Twelve Data sent no usable rate."),
      );
    }
    return { results, credits: pairs.length };
  }
}
