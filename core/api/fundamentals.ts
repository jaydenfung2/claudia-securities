import { Hono } from "hono";
import { FA_LINES, type FaLine, type Filing, type FilingsResponse, type FundamentalsResponse } from "../../shared/api/fundamentals";
import { ApiError } from "../../worker/errors";
import type { AppEnv } from "../../worker/types";
import { candidateTags, DEI_SHARES_TAG, latestEnd, reduceFundamentals, type Candidate } from "../market/fundamentals";
import { getBlobStore, getMarketDeps } from "../market/deps";
import { SecEdgar, type SecConcept, type SecSubmissions } from "../market/providers/sec";
import { findListingRow, parseListingId } from "./listings";

export const fundamentalsApp = new Hono<AppEnv>();

const US_MICS: ReadonlySet<string> = new Set(["XNAS", "XNYS", "ARCX", "XASE", "BATS", "IEXG"]);
const FRESH_MS = 24 * 3600 * 1000;
const MAX_FILINGS = 200;
const MAX_CONCEPT_CALLS = 45;
const REPORT_FORMS: ReadonlySet<string> = new Set(["10-K", "10-Q", "20-F", "40-F"]);

type Reason = "no_filer" | "not_us" | "sec_error";

const emptyFilings = (listingId: string, cik: string | null, reason: Reason | null, stale = false): FilingsResponse => ({
  listingId, cik, entityName: null, industry: null, sic: null, fiscalYearEnd: null, filings: [], stale, reason,
});

const emptyFunds = (listingId: string, cik: string | null, reason: Reason | null, stale = false): FundamentalsResponse => ({
  listingId, cik, entityName: null, currency: null, taxonomy: null, tags: {}, annual: [], quarterly: [],
  sharesOutstanding: null, latestFiling: null, builtAt: null, stale, reason,
});

function readStored<T>(text: string | null, ok: (v: Record<string, unknown>) => boolean): T | null {
  if (text === null) return null;
  try {
    const v = JSON.parse(text) as unknown;
    return typeof v === "object" && v !== null && ok(v as Record<string, unknown>) ? (v as T) : null;
  } catch {
    return null;
  }
}

interface Target {
  listingId: string;
  cik: string | null;
  reason: "no_filer" | "not_us" | null;
}

async function resolveTarget(c: { env: { DB: D1Database }; req: { param(n: string): string } }): Promise<Target> {
  const parsed = parseListingId(c.req.param("listingId"));
  const listing = parsed ? await findListingRow(c.env.DB, parsed.exchange, parsed.symbol) : null;
  if (!listing) throw new ApiError("not_found", "No such listing.");
  if (!US_MICS.has(listing.exchange)) return { listingId: listing.listingId, cik: null, reason: "not_us" };
  const row = await c.env.DB.prepare("SELECT cik FROM security_directory WHERE symbol = ? AND exchange = ?")
    .bind(listing.symbol, listing.exchange)
    .first<{ cik: string | null }>();
  const cik = row?.cik && /^\d{10}$/.test(row.cik) ? row.cik : null;
  return { listingId: listing.listingId, cik, reason: cik ? null : "no_filer" };
}

// ---------------------------------------------------------------------- filings

interface StoredFilings {
  fetchedAt: string;
  body: FilingsResponse;
}

const readFilings = (text: string | null) =>
  readStored<StoredFilings>(text, (v) => typeof v["fetchedAt"] === "string" && typeof v["body"] === "object" && v["body"] !== null);

function reduceFilings(listingId: string, cik: string, sub: SecSubmissions): FilingsResponse {
  const r = sub.filings?.recent ?? {};
  const acc = r.accessionNumber ?? [];
  const cikPath = String(Number(cik));
  const filings: Filing[] = [];
  for (let i = 0; i < acc.length; i++) {
    const accession = acc[i];
    const form = r.form?.[i];
    const filed = r.filingDate?.[i];
    if (typeof accession !== "string" || typeof form !== "string" || typeof filed !== "string") continue;
    const doc = r.primaryDocument?.[i];
    const folder = `https://www.sec.gov/Archives/edgar/data/${cikPath}/${accession.replaceAll("-", "")}`;
    filings.push({
      form,
      filed,
      reportDate: r.reportDate?.[i] || null,
      accession,
      description: r.primaryDocDescription?.[i] ?? "",
      url: doc ? `${folder}/${encodeURIComponent(doc)}` : folder,
    });
  }
  filings.sort((a, b) => (a.filed < b.filed ? 1 : a.filed > b.filed ? -1 : 0));
  return {
    listingId,
    cik,
    entityName: sub.name ?? null,
    industry: sub.sicDescription || null,
    sic: sub.sic || null,
    fiscalYearEnd: sub.fiscalYearEnd || null,
    filings: filings.slice(0, MAX_FILINGS),
    stale: false,
    reason: null,
  };
}

/** The filings summary for a CIK: fresh from R2, else refetched, else the stored copy marked stale. `ok` is false on SEC failure. */
async function loadFilings(
  sec: SecEdgar,
  listingId: string,
  cik: string,
  now: Date,
  blobs: ReturnType<typeof getBlobStore>,
): Promise<{ body: FilingsResponse; ok: boolean }> {
  const key = `sec/filings/${cik}.json`;
  const stored = readFilings(await blobs.get(key));
  if (stored && now.getTime() - new Date(stored.fetchedAt).getTime() < FRESH_MS) {
    return { body: { ...stored.body, listingId, stale: false, reason: null }, ok: true };
  }
  try {
    const body = reduceFilings(listingId, cik, await sec.submissions(cik));
    await blobs.put(key, JSON.stringify({ fetchedAt: now.toISOString(), body } satisfies StoredFilings));
    return { body, ok: true };
  } catch {
    return stored
      ? { body: { ...stored.body, listingId, stale: true, reason: "sec_error" }, ok: false }
      : { body: emptyFilings(listingId, cik, "sec_error"), ok: false };
  }
}

const makeSec = (email: string): SecEdgar =>
  new SecEdgar({ fetch: getMarketDeps().fetch, userAgent: `Claudia Securities ${email}` });

// GET /api/fundamentals/:listingId/filings
fundamentalsApp.get("/:listingId/filings", async (c) => {
  const t = await resolveTarget(c);
  if (t.reason || !t.cik) return c.json(emptyFilings(t.listingId, t.cik, t.reason));
  const { body } = await loadFilings(makeSec(c.var.user.email), t.listingId, t.cik, getMarketDeps().now(), getBlobStore(c.env));
  return c.json(body);
});

// ---------------------------------------------------------------------- fundamentals

const readFunds = (text: string | null) =>
  readStored<FundamentalsResponse>(
    text,
    (v) => typeof v["builtAt"] === "string" && Array.isArray(v["annual"]) && Array.isArray(v["quarterly"]),
  );

/** Fetches the fallbacks of every line (in parallel through the client's pool) and reduces them. Throws on SEC failure. */
async function buildFundamentals(sec: SecEdgar, cik: string, latest: Filing, fallbackName: string | null) {
  const cutoff = new Date(Date.parse(latest.reportDate ?? latest.filed) - 400 * 86_400_000).toISOString().slice(0, 10);
  let calls = 0;
  let failed = false;
  const get = async (taxonomy: string, tag: string): Promise<SecConcept | null> => {
    if (failed || calls >= MAX_CONCEPT_CALLS) return null;
    calls++;
    try {
      return await sec.concept(cik, taxonomy, tag);
    } catch (e) {
      failed = true;
      throw e;
    }
  };

  const candidates: Partial<Record<FaLine, Candidate[]>> = {};
  const perLine = async (line: FaLine) => {
    const found: Candidate[] = [];
    for (const { taxonomy, tag } of candidateTags(line)) {
      const concept = await get(taxonomy, tag);
      if (!concept) continue;
      const end = latestEnd(concept, line);
      if (end === null) continue;
      found.push({ taxonomy, tag, concept });
      if (end >= cutoff) break; // current coverage: stop trying fallbacks
    }
    candidates[line] = found;
  };
  const [dei] = await Promise.all([get("dei", DEI_SHARES_TAG), ...FA_LINES.map(perLine)]);
  return reduceFundamentals({ candidates, dei, entityName: fallbackName });
}

// GET /api/fundamentals/:listingId
fundamentalsApp.get("/:listingId", async (c) => {
  const t = await resolveTarget(c);
  if (t.reason || !t.cik) return c.json(emptyFunds(t.listingId, t.cik, t.reason));
  const { cik, listingId } = t;
  const now = getMarketDeps().now();
  const blobs = getBlobStore(c.env);
  const key = `sec/fundamentals/${cik}.json`;
  const cached = readFunds(await blobs.get(key));
  const serve = (body: FundamentalsResponse) => c.json({ ...body, listingId, cik });

  if (cached && cached.builtAt && now.getTime() - new Date(cached.builtAt).getTime() < FRESH_MS) {
    return serve({ ...cached, stale: false, reason: null });
  }
  const failure = () =>
    cached ? serve({ ...cached, stale: true, reason: "sec_error" }) : c.json(emptyFunds(listingId, cik, "sec_error"));

  const sec = makeSec(c.var.user.email);
  const filings = await loadFilings(sec, listingId, cik, now, blobs);
  if (!filings.ok) return failure();
  const latest = filings.body.filings.find((f) => REPORT_FORMS.has(f.form));
  if (!latest) return cached ? serve({ ...cached, stale: false, reason: null }) : c.json(emptyFunds(listingId, cik, "no_filer"));
  const latestFiling = { form: latest.form, filed: latest.filed, accession: latest.accession };

  if (cached && cached.latestFiling?.accession === latest.accession) {
    const restamped: FundamentalsResponse = { ...cached, builtAt: now.toISOString(), stale: false, reason: null };
    await blobs.put(key, JSON.stringify(restamped));
    return serve(restamped);
  }

  try {
    const reduced = await buildFundamentals(sec, cik, latest, filings.body.entityName);
    const built: FundamentalsResponse = {
      listingId, cik, ...reduced, latestFiling, builtAt: now.toISOString(), stale: false, reason: null,
    };
    await blobs.put(key, JSON.stringify(built));
    return serve(built);
  } catch {
    return failure();
  }
});
