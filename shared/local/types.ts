/**
 * Contracts between the local data layer (shared/local), the device-side data sources
 * (shared/devicedata) and the API client. See doc 12.
 *
 * Screens keep calling api.get("/api/...") and useApi(...). The client first asks the local
 * router; a matching local route answers from the device (local database or outside sources)
 * with exactly the same JSON shape the server route returns. Unmatched paths go to the server.
 */

export interface LocalRequest {
  /** The full relative path without query, e.g. "/api/market/history/XNAS:NVDA". */
  path: string;
  /** Named params from the route pattern, already URI-decoded. */
  params: Record<string, string>;
  query: URLSearchParams;
}

/** Returns the JSON body the matching server route would return. Throw ApiError (shared/api/client) for errors. */
export type LocalHandler = (req: LocalRequest) => Promise<unknown>;

export interface LocalRoute {
  /** Express-style pattern on the path, e.g. "/api/market/history/:listingId". Matched in registration order. */
  pattern: string;
  handler: LocalHandler;
}

/** Small text store kept on the device (IndexedDB). For cached outside data such as history and fundamentals. */
export interface BlobCache {
  get(key: string): Promise<string | null>;
  put(key: string, text: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** One listing as the device knows it, from the synced fund securities or the local ticker directory. */
export interface LocalListing {
  /** "<MIC>:<SYMBOL>" */
  listingId: string;
  symbol: string;
  /** MIC */
  exchange: string;
  name: string;
  assetClass: string;
  currency: string;
  /** Set when the listing is a fund security. */
  securityId: string | null;
  active: boolean;
  /** SEC company number, 10 digits, when known from the directory. */
  cik: string | null;
}

/** What device-side data sources may read from the local data layer. Implemented by shared/local. */
export interface LocalData {
  /** Look up "<MIC>:<SYMBOL>" (or a bare securityId). Securities win over directory rows. null when unknown. */
  resolveListing(id: string): Promise<LocalListing | null>;
  /** Manual daily closes from the synced prices_daily table, oldest first. */
  manualCloses(securityId: string): Promise<{ date: string; close: string }[]>;
  /** Device cache for outside data (survives restarts and sign out: it holds only public data). */
  blobs: BlobCache;
}
