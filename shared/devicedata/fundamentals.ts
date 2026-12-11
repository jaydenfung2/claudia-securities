import { emptyFilings, emptyFunds, loadFilings, loadFundamentals, US_MICS } from "../../core/market/filings";
import { SecEdgar } from "../../core/market/providers/sec";
import { ApiError } from "../api/client";
import { getLocalData } from "../local/registry";
import type { LocalListing, LocalRoute } from "../local/types";
import { now as clockNow } from "./deps";
import { parseListingId } from "./market";
import { platformFetch } from "./platformFetch";

// The native layer sets the SEC User-Agent (contact email), so none is built here.
const makeSec = (): SecEdgar => new SecEdgar({ fetch: platformFetch, userAgent: "native" });

interface Target {
  listingId: string;
  cik: string | null;
  reason: "no_filer" | "not_us" | null;
}

async function resolveTarget(rawId: string): Promise<Target> {
  const parsed = parseListingId(rawId);
  const listing: LocalListing | null = parsed ? await getLocalData().resolveListing(`${parsed.exchange}:${parsed.symbol}`) : null;
  if (!listing) throw new ApiError(404, "not_found", "No such listing.");
  if (!US_MICS.has(listing.exchange)) return { listingId: listing.listingId, cik: null, reason: "not_us" };
  const cik = listing.cik && /^\d{10}$/.test(listing.cik) ? listing.cik : null;
  return { listingId: listing.listingId, cik, reason: cik ? null : "no_filer" };
}

export const fundamentalsRoutes: LocalRoute[] = [
  {
    pattern: "/api/fundamentals/:listingId/filings",
    handler: async (req) => {
      const t = await resolveTarget(req.params["listingId"] ?? "");
      if (t.reason || !t.cik) return emptyFilings(t.listingId, t.cik, t.reason);
      return (await loadFilings(makeSec(), t.listingId, t.cik, clockNow(), getLocalData().blobs)).body;
    },
  },
  {
    pattern: "/api/fundamentals/:listingId",
    handler: async (req) => {
      const t = await resolveTarget(req.params["listingId"] ?? "");
      if (t.reason || !t.cik) return emptyFunds(t.listingId, t.cik, t.reason);
      return loadFundamentals(makeSec(), getLocalData().blobs, clockNow(), t.listingId, t.cik);
    },
  },
];
