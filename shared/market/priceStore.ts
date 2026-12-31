import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { api, ApiError, type FxRate, type NoQuoteReason, type QuotesResponse, type Quote } from "@shared/api";

/** One shared store for prices (doc 06). Windows register ids; this is the only place that fetches them. */

export const DEBOUNCE_MS = 300;
export const POLL_MS = 60_000;
export const CHUNK = 100;
const BASE = "GBP";

export interface PriceState {
  /** Latest quote per securityId. Kept when a later poll fails. */
  quotes: Record<string, Quote>;
  /** Why an id has no quote. */
  missing: Record<string, NoQuoteReason>;
  /** When each id's data last arrived (ISO UTC). */
  fetchedAt: Record<string, string>;
  fx: Record<string, FxRate>;
  budget: QuotesResponse["budget"] | null;
  /** The last failed poll, cleared by the next good one. */
  error: ApiError | null;
}

const empty = (): PriceState => ({ quotes: {}, missing: {}, fetchedAt: {}, fx: {}, budget: null, error: null });

export const usePriceStore = create<PriceState>(() => empty());

const refs = new Map<string, number>();
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let listening = false;
let inflight: Promise<void> | null = null;
let rerun = false;
let rerunForce = false;

const registeredIds = (): string[] => [...refs.keys()].sort();

function toError(e: unknown): ApiError {
  return e instanceof ApiError ? e : new ApiError(0, "error", "Something went wrong.");
}

async function runRefreshPrices(force = false): Promise<void> {
  const ids = registeredIds();
  if (ids.length === 0) return;
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
  const suffix = force ? "&refresh=1" : "";
  const results = await Promise.allSettled(
    chunks.map((c) => api.get<QuotesResponse>(`/api/market/quotes?ids=${c.map(encodeURIComponent).join(",")}&base=${BASE}${suffix}`)),
  );
  const now = new Date().toISOString();
  usePriceStore.setState((s) => {
    const next: PriceState = { ...s, quotes: { ...s.quotes }, missing: { ...s.missing }, fetchedAt: { ...s.fetchedAt }, fx: { ...s.fx }, error: null };
    results.forEach((r, i) => {
      if (r.status === "rejected") {
        next.error = toError(r.reason);
        return;
      }
      const res = r.value;
      for (const id of chunks[i] ?? []) {
        const q = res.quotes[id];
        const m = res.missing[id];
        if (q) {
          next.quotes[id] = q;
          delete next.missing[id];
        } else if (m) {
          // A fresh "missing" replaces nothing we hold: a kept quote stays until the server says it is gone.
          next.missing[id] = m;
          delete next.quotes[id];
        } else continue;
        next.fetchedAt[id] = now;
      }
      Object.assign(next.fx, res.fx);
      next.budget = res.budget;
    });
    return next;
  });
}

/** One batched request per 100 ids for every registered id. Overlapping calls coalesce into at most one follow-up pass. */
export function refreshPrices(opts?: { force?: boolean }): Promise<void> {
  const force = Boolean(opts?.force);
  if (inflight) {
    rerun = true;
    if (force) rerunForce = true;
    return inflight;
  }
  const p = runRefreshPrices(force).finally(() => {
    inflight = null;
    if (rerun && refs.size > 0) {
      const nextForce = rerunForce;
      rerun = false;
      rerunForce = false;
      void refreshPrices({ force: nextForce });
    } else {
      rerun = false;
      rerunForce = false;
    }
  });
  inflight = p;
  return p;
}

function scheduleSoon(): void {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => void refreshPrices(), DEBOUNCE_MS);
}

function onVisibility(): void {
  if (!document.hidden) {
    void refreshPrices();
    startPolling();
  } else stopPolling();
}

function startPolling(): void {
  if (pollTimer !== undefined || refs.size === 0 || document.hidden) return;
  pollTimer = setInterval(() => {
    if (!document.hidden) void refreshPrices();
  }, POLL_MS);
}

function stopPolling(): void {
  clearInterval(pollTimer);
  pollTimer = undefined;
}

function stopAll(): void {
  clearTimeout(debounceTimer);
  debounceTimer = undefined;
  stopPolling();
  if (listening) {
    document.removeEventListener("visibilitychange", onVisibility);
    listening = false;
  }
}

/** Registers ids for one window. Returns the function that removes them again. */
export function registerPriceIds(ids: readonly string[]): () => void {
  const mine = [...new Set(ids)];
  let fresh = false;
  for (const id of mine) {
    const n = refs.get(id) ?? 0;
    refs.set(id, n + 1);
    if (n === 0 && usePriceStore.getState().fetchedAt[id] === undefined) fresh = true;
  }
  if (mine.length > 0 && !listening) {
    document.addEventListener("visibilitychange", onVisibility);
    listening = true;
  }
  if (mine.length > 0) startPolling();
  if (fresh && !document.hidden) scheduleSoon();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    for (const id of mine) {
      const n = (refs.get(id) ?? 0) - 1;
      if (n <= 0) refs.delete(id);
      else refs.set(id, n);
    }
    if (refs.size === 0) stopAll();
  };
}

/** Test helper: forget every registration, timer and price. */
export function resetPriceStore(): void {
  refs.clear();
  stopAll();
  inflight = null;
  rerun = false;
  rerunForce = false;
  usePriceStore.setState(empty(), true);
}

export interface Prices {
  quotes: Record<string, Quote>;
  missing: Record<string, NoQuoteReason>;
  fx: Record<string, FxRate>;
  budget: QuotesResponse["budget"] | null;
  /** The oldest fetch time among the ids that have data, or null. */
  fetchedAt: string | null;
  /** Whether any of these ids has been answered yet. */
  loaded: boolean;
  error: ApiError | null;
  refresh: () => void;
}

/** Prices for the ids a window shows. Registers them while mounted. */
export function usePrices(securityIds: readonly string[]): Prices {
  const key = [...new Set(securityIds)].sort().join(",");
  const ids = useMemo(() => (key === "" ? [] : key.split(",")), [key]);
  useEffect(() => registerPriceIds(ids), [ids]);
  const fx = usePriceStore((s) => s.fx);
  const budget = usePriceStore((s) => s.budget);
  const error = usePriceStore((s) => s.error);
  const scoped = usePriceStore(
    useShallow((s) => {
      const out: (Quote | NoQuoteReason | string | undefined)[] = [];
      for (const id of ids) {
        out.push(s.quotes[id], s.missing[id], s.fetchedAt[id]);
      }
      return out;
    }),
  );
  return useMemo(() => {
    const quotes: Record<string, Quote> = {};
    const missing: Record<string, NoQuoteReason> = {};
    let oldest: string | null = null;
    let loaded = false;
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i] as string;
      const q = scoped[i * 3] as Quote | undefined;
      const m = scoped[i * 3 + 1] as NoQuoteReason | undefined;
      const at = scoped[i * 3 + 2] as string | undefined;
      if (q) quotes[id] = q;
      if (m) missing[id] = m;
      if (at !== undefined) {
        loaded = true;
        if (oldest === null || at < oldest) oldest = at;
      }
    }
    return {
      quotes,
      missing,
      fx,
      budget,
      fetchedAt: oldest,
      loaded,
      error,
      refresh: () => void refreshPrices(),
    };
  }, [ids, scoped, fx, budget, error]);
}
