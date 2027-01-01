/**
 * Platform bridge. Every network call the terminal makes goes through here, so the same screens
 * work inside the desktop app (where the native Rust layer makes the calls) and in a browser during
 * local development (plain fetch, plus a Vite dev proxy for outside sources).
 *
 * Doc 12: the app is the platform. The server is only asked for shared data and writes. Outside
 * data (SEC, market data, the ticker directory files) is fetched by the device itself.
 */

/** Outside sources the device may call. Each maps to one fixed https base in the native layer. */
export type ExternalSource =
  /** https://data.sec.gov (JSON APIs). Native layer adds the SEC User-Agent. */
  | "sec-data"
  /** https://www.sec.gov (company_tickers.json, filing index). Native layer adds the SEC User-Agent. */
  | "sec-www"
  /** https://api.twelvedata.com. Native layer adds the person's own API key (apikey=...). */
  | "twelvedata"
  /** https://www.nasdaqtrader.com (symbol directory files). */
  | "nasdaqtrader"
  /** https://gamma-api.polymarket.com (Polymarket events and markets metadata). */
  | "polymarket-gamma"
  /** https://clob.polymarket.com (Polymarket orderbook). */
  | "polymarket-clob"
  /** https://data-api.polymarket.com (Polymarket v2 price history). */
  | "polymarket-data"
  /** https://cdn-api.cboe.com (Cboe delayed quotes & options chains). */
  | "cboe"
  /** https://api.nasdaq.com (Nasdaq public delayed US equity & ETF options chains). */
  | "nasdaq-api"
  /** https://news.google.com (Google News RSS feed). */
  | "google-news"
  /** https://home.treasury.gov (US Treasury daily yield curve rates). */
  | "treasury"
  /** https://api.fiscaldata.treasury.gov (US Treasury Fiscal Data JSON API). */
  | "fiscaldata"
  /** https://api.stlouisfed.org (FRED macro series; optional user api_key). */
  | "fred"
  /** https://query2.finance.yahoo.com (Yahoo Finance quoteSummary & earnings calendar; native/dev manages cookie+crumb). */
  | "yahoo"
  /** https://data-api.ecb.europa.eu (ECB Euro Area yield curve and policy rates). */
  | "ecb"
  /** https://www.bankofengland.co.uk (Bank of England Bank Rate and UK Gilt yields). */
  | "boe"
  /** https://www.mof.go.jp (Japan Ministry of Finance JGB yield curve CSV). */
  | "mof-jp"
  /** https://www.bankofcanada.ca (Bank of Canada Valet benchmark yields and policy rate). */
  | "boc";

export interface RawResponse {
  status: number;
  body: string;
  contentType: string | null;
}

/** The server or outside source could not be reached at all (no answer). */
export class PlatformNetworkError extends Error {
  constructor(message = "Could not reach the server.") {
    super(message);
    this.name = "PlatformNetworkError";
  }
}

export interface ExternalStatus {
  /** True when market data can be fetched (the app has the person's Twelve Data key, or dev proxy has one). */
  twelvedata: boolean;
  /** True when an optional FRED API key is configured. */
  fred?: boolean;
}

export interface Platform {
  /** "app" inside the desktop app (bundled screens), "web" in a browser (local development only). */
  readonly kind: "app" | "web";
  /**
   * Call our own server. `path` is a relative /api/... path. In the app the native layer adds the
   * server address and the Cloudflare Access token. An expired or missing sign-in comes back as
   * status 401. Throws PlatformNetworkError when there is no answer.
   */
  server(method: string, path: string, body?: string, headers?: Record<string, string>): Promise<RawResponse>;
  /**
   * GET from an outside source. `pathAndQuery` starts with "/" and is relative to the source's base,
   * e.g. ("sec-data", "/submissions/CIK0000320193.json"). Never put keys in it: the native layer
   * adds them. Throws PlatformNetworkError when there is no answer.
   */
  external(source: ExternalSource, pathAndQuery: string): Promise<RawResponse>;
  /** What outside data is usable right now. */
  externalStatus(): Promise<ExternalStatus>;
  /** The signed-in person's email, used as the SEC contact in the User-Agent (SEC fair-access policy). */
  setContactEmail(email: string): Promise<void>;
  /** Opens an external http(s) URL in the user's system browser. */
  openExternal?(url: string): Promise<void>;
}

declare const __DEV_HAS_FRED__: boolean | undefined;
declare const __DEV_HAS_TWELVEDATA__: boolean | undefined;

/** Browser implementation, for local development (`npm run dev`). Outside sources go through the Vite proxy at /ext/<source>. */
export const webPlatform: Platform = {
  kind: "web",
  async server(method, path, body, headers) {
    let res: Response;
    try {
      res = await fetch(path, {
        method,
        credentials: "same-origin",
        // Access answers an expired cookie with a cross-origin 302. Do not follow it.
        redirect: "manual",
        headers: { Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
        ...(body !== undefined ? { body } : {}),
      });
    } catch {
      throw new PlatformNetworkError();
    }
    if (res.type === "opaqueredirect" || res.status === 0) return { status: 401, body: "", contentType: null };
    return { status: res.status, body: await res.text(), contentType: res.headers.get("Content-Type") };
  },
  async external(source, pathAndQuery) {
    let res: Response;
    try {
      res = await fetch(`/ext/${source}${pathAndQuery}`, { credentials: "omit" });
    } catch {
      throw new PlatformNetworkError("Could not reach the data source.");
    }
    return { status: res.status, body: await res.text(), contentType: res.headers.get("Content-Type") };
  },
  async externalStatus() {
    return {
      twelvedata: typeof __DEV_HAS_TWELVEDATA__ !== "undefined" ? __DEV_HAS_TWELVEDATA__ : false,
      fred: typeof __DEV_HAS_FRED__ !== "undefined" ? __DEV_HAS_FRED__ : false,
    };
  },
  async setContactEmail() {
    // The dev proxy uses DEV_USER_EMAIL from .dev.vars.
  },
  async openExternal(url: string) {
    if (typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
  },
};

let current: Platform | null = null;
let nativeFactory: (() => Platform | null) | null = null;

/** Called once by shared/platform/native.ts so the app build can supply its implementation. */
export function registerNativePlatform(factory: () => Platform | null): void {
  nativeFactory = factory;
  current = null;
}

export function getPlatform(): Platform {
  if (!current) current = nativeFactory?.() ?? webPlatform;
  return current;
}

/** Opens an external http(s) link via the native shell in the desktop app, or a new tab in browser dev. */
export async function openExternalUrl(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  const p = getPlatform();
  if (p.openExternal) {
    await p.openExternal(url);
  } else if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

/** Test hook. Pass null to go back to the default. */
export function setPlatformForTests(p: Platform | null): void {
  current = p;
}
