import { getPlatform, type ExternalSource } from "../platform";

/** Which native source serves a given outside host. */
const SOURCES: Readonly<Record<string, ExternalSource>> = {
  "api.twelvedata.com": "twelvedata",
  "data.sec.gov": "sec-data",
  "www.sec.gov": "sec-www",
  "www.nasdaqtrader.com": "nasdaqtrader",
  "gamma-api.polymarket.com": "polymarket-gamma",
  "clob.polymarket.com": "polymarket-clob",
  "data-api.polymarket.com": "polymarket-data",
  "cdn-api.cboe.com": "cboe",
  "api.nasdaq.com": "nasdaq-api",
  "news.google.com": "google-news",
  "home.treasury.gov": "treasury",
  "api.fiscaldata.treasury.gov": "fiscaldata",
  "api.stlouisfed.org": "fred",
  "query2.finance.yahoo.com": "yahoo",
  "data-api.ecb.europa.eu": "ecb",
  "www.bankofengland.co.uk": "boe",
  "www.mof.go.jp": "mof-jp",
  "www.bankofcanada.ca": "boc",
};

/**
 * A fetch that sends outside calls through getPlatform().external(). The providers in core/market
 * build full https URLs; this maps host to source and sends only path and query. The native layer
 * adds keys and the SEC User-Agent, so any apikey parameter and request headers are dropped here.
 * A PlatformNetworkError is thrown like a network failure, which the providers already handle.
 */
export const platformFetch: typeof fetch = async (input) => {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(raw);
  const source = SOURCES[url.hostname];
  if (!source) throw new Error(`No outside source for host ${url.hostname}.`);
  url.searchParams.delete("apikey");
  url.searchParams.delete("api_key");
  const query = url.searchParams.toString();
  const res = await getPlatform().external(source, `${url.pathname}${query ? `?${query}` : ""}`);
  return new Response(res.body, {
    status: res.status,
    headers: res.contentType ? { "Content-Type": res.contentType } : {},
  });
};
