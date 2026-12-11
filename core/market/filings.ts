import { FA_LINES, type FaLine, type Filing, type FilingsResponse, type FundamentalsResponse } from "../../shared/api/fundamentals";
import { candidateTags, decodeEntities, DEI_SHARES_TAG, latestEnd, latestReportFiling, reduceFundamentals, type Candidate } from "./fundamentals";
import type { SecConcept, SecEdgar, SecSubmissions } from "./providers/sec";

/** Where summaries are kept: R2 on the Worker, the device blob cache in the app. */
export interface BlobStore {
  get(key: string): Promise<string | null>;
  put(key: string, text: string): Promise<void>;
}

/**
 * SEC filings and fundamentals flow, free of Worker types: shared by the Worker routes
 * (core/api/fundamentals.ts) and the device (shared/devicedata). Storage is any BlobStore.
 */
export const US_MICS: ReadonlySet<string> = new Set(["XNAS", "XNYS", "ARCX", "XASE", "BATS", "IEXG"]);
const FRESH_MS = 24 * 3600 * 1000;
const MAX_FILINGS = 200;
const MAX_CONCEPT_CALLS = 45;
const REPORT_FORMS: ReadonlySet<string> = new Set(["10-K", "10-K/A", "10-Q", "10-Q/A", "20-F", "20-F/A", "40-F", "40-F/A"]);


export type Reason = "no_filer" | "not_us" | "sec_error";

export const emptyFilings = (listingId: string, cik: string | null, reason: Reason | null, stale = false): FilingsResponse => ({
  listingId, cik, entityName: null, industry: null, sic: null, fiscalYearEnd: null, filings: [], stale, reason,
});

export const emptyFunds = (listingId: string, cik: string | null, reason: Reason | null, stale = false): FundamentalsResponse => ({
  listingId, cik, entityName: null, currency: null, taxonomy: null, tags: {}, annual: [], quarterly: [],
  sharesOutstanding: null, latestFiling: null, builtAt: null, stale, reason,
});

export function readStored<T>(text: string | null, ok: (v: Record<string, unknown>) => boolean): T | null {
  if (text === null) return null;
  try {
    const v = JSON.parse(text) as unknown;
    return typeof v === "object" && v !== null && ok(v as Record<string, unknown>) ? (v as T) : null;
  } catch {
    return null;
  }
}


// ---------------------------------------------------------------------- filings

interface StoredFilings {
  fetchedAt: string;
  body: FilingsResponse;
  /** Latest report filing anywhere in filings.recent (the 200-row body may hold none). Not sent to the browser. */
  latestReport?: Filing | null;
}

const readFilings = (text: string | null) =>
  readStored<StoredFilings>(text, (v) => typeof v["fetchedAt"] === "string" && typeof v["body"] === "object" && v["body"] !== null);

/** Each path segment encoded on its own, so "xslF345X06/form4.xml" stays a path. */
const encodePath = (doc: string): string => doc.split("/").map(encodeURIComponent).join("/");

export function reduceFilings(listingId: string, cik: string, sub: SecSubmissions): { body: FilingsResponse; latestReport: Filing | null } {
  const r = sub.filings?.recent ?? {};
  const acc = r.accessionNumber ?? [];
  const cikPath = String(Number(cik));
  const filings: Filing[] = [];
  let latestReport: Filing | null = null;
  for (let i = 0; i < acc.length; i++) {
    const accession = acc[i];
    const form = r.form?.[i];
    const filed = r.filingDate?.[i];
    if (typeof accession !== "string" || typeof form !== "string" || typeof filed !== "string") continue;
    const doc = r.primaryDocument?.[i];
    const folder = `https://www.sec.gov/Archives/edgar/data/${cikPath}/${accession.replaceAll("-", "")}`;
    const filing: Filing = {
      form,
      filed,
      reportDate: r.reportDate?.[i] || null,
      accession,
      description: decodeEntities(r.primaryDocDescription?.[i] ?? ""),
      url: doc ? `${folder}/${encodePath(doc)}` : folder,
    };
    filings.push(filing);
    if (REPORT_FORMS.has(form) && (!latestReport || filed > latestReport.filed)) latestReport = filing;
  }
  filings.sort((a, b) => (a.filed < b.filed ? 1 : a.filed > b.filed ? -1 : 0));
  return {
    body: {
      listingId,
      cik,
      entityName: sub.name ? decodeEntities(sub.name) : null,
      industry: sub.sicDescription ? decodeEntities(sub.sicDescription) : null,
      sic: sub.sic || null,
      fiscalYearEnd: sub.fiscalYearEnd || null,
      filings: filings.slice(0, MAX_FILINGS),
      stale: false,
      reason: null,
    },
    latestReport,
  };
}

const storedLatest = (s: StoredFilings): Filing | null => s.latestReport ?? s.body.filings.find((f) => REPORT_FORMS.has(f.form)) ?? null;

/** The filings summary for a CIK: fresh from R2, else refetched, else the stored copy marked stale. `ok` is false on SEC failure. */
export async function loadFilings(
  sec: SecEdgar,
  listingId: string,
  cik: string,
  now: Date,
  blobs: BlobStore,
): Promise<{ body: FilingsResponse; ok: boolean; latestReport: Filing | null }> {
  const key = `sec/filings/${cik}.json`;
  const stored = readFilings(await blobs.get(key));
  if (stored && now.getTime() - new Date(stored.fetchedAt).getTime() < FRESH_MS) {
    return { body: { ...stored.body, listingId, stale: false, reason: null }, ok: true, latestReport: storedLatest(stored) };
  }
  try {
    const { body, latestReport } = reduceFilings(listingId, cik, await sec.submissions(cik));
    await blobs.put(key, JSON.stringify({ fetchedAt: now.toISOString(), body, latestReport } satisfies StoredFilings));
    return { body, ok: true, latestReport };
  } catch {
    return stored
      ? { body: { ...stored.body, listingId, stale: true, reason: "sec_error" }, ok: false, latestReport: storedLatest(stored) }
      : { body: emptyFilings(listingId, cik, "sec_error"), ok: false, latestReport: null };
  }
}


// ---------------------------------------------------------------------- fundamentals

export const readFunds = (text: string | null) =>
  readStored<FundamentalsResponse>(
    text,
    (v) => typeof v["builtAt"] === "string" && Array.isArray(v["annual"]) && Array.isArray(v["quarterly"]),
  );

/** Fetches the fallbacks of every line (in parallel through the client's pool) and reduces them. Throws on SEC failure. */
export async function buildFundamentals(sec: SecEdgar, cik: string, anchor: string, dei: SecConcept | null, fallbackName: string | null) {
  const cutoff = new Date(Date.parse(anchor) - 400 * 86_400_000).toISOString().slice(0, 10);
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
  await Promise.all(FA_LINES.map(perLine));
  return reduceFundamentals({ candidates, dei, entityName: fallbackName });
}


/**
 * The fundamentals summary for a CIK: the stored copy while younger than a day, else a check of the
 * latest 10-K/10-Q/20-F/40-F (one small dei call) and a rebuild only when a newer filing exists.
 * Never throws: SEC failures serve the stored copy marked stale with reason "sec_error".
 */
export async function loadFundamentals(
  sec: SecEdgar,
  blobs: BlobStore,
  now: Date,
  listingId: string,
  cik: string,
): Promise<FundamentalsResponse> {
  const key = `sec/fundamentals/${cik}.json`;
  const cached = readFunds(await blobs.get(key));
  const serve = (body: FundamentalsResponse): FundamentalsResponse => ({ ...body, listingId, cik });

  if (cached && cached.builtAt && now.getTime() - new Date(cached.builtAt).getTime() < FRESH_MS) {
    return serve({ ...cached, stale: false, reason: null });
  }
  const failure = () =>
    cached ? serve({ ...cached, stale: true, reason: "sec_error" }) : emptyFunds(listingId, cik, "sec_error");

  // Freshness comes from the small dei share-count concept: every 10-K/10-Q/20-F/40-F cover reports it.
  let dei: SecConcept | null;
  try {
    dei = await sec.concept(cik, "dei", DEI_SHARES_TAG);
  } catch {
    return failure();
  }
  const fromDei = latestReportFiling(dei);
  let latestFiling: { form: string; filed: string; accession: string };
  let anchor: string;
  let fallbackName: string | null = dei?.entityName ?? null;
  if (fromDei) {
    latestFiling = { form: fromDei.form, filed: fromDei.filed, accession: fromDei.accession };
    anchor = fromDei.end || fromDei.filed;
  } else {
    // No dei facts (404 or no report forms): fall back to the submissions file.
    const filings = await loadFilings(sec, listingId, cik, now, blobs);
    if (!filings.ok) return failure();
    const latest = filings.latestReport;
    if (!latest) return cached ? serve({ ...cached, stale: false, reason: null }) : emptyFunds(listingId, cik, "no_filer");
    latestFiling = { form: latest.form, filed: latest.filed, accession: latest.accession };
    anchor = latest.reportDate ?? latest.filed;
    fallbackName = filings.body.entityName;
  }

  if (cached && cached.latestFiling?.accession === latestFiling.accession) {
    const restamped: FundamentalsResponse = { ...cached, builtAt: now.toISOString(), stale: false, reason: null };
    await blobs.put(key, JSON.stringify(restamped));
    return serve(restamped);
  }

  try {
    const reduced = await buildFundamentals(sec, cik, anchor, dei, fallbackName);
    const built: FundamentalsResponse = {
      listingId, cik, ...reduced, latestFiling, builtAt: now.toISOString(), stale: false, reason: null,
    };
    await blobs.put(key, JSON.stringify(built));
    return serve(built);
  } catch {
    return failure();
  }
}
