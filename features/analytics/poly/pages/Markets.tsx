import { useCallback, useEffect, useState } from "react";
import { api, useApi } from "@shared/api";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  LoadingRows,
  TextField,
  useSetOptions,
  useSetSubpage,
  useWindowStatus,
  type Column,
} from "@shared/ui";
import type { PolyLink } from "../types";
import {
  fetchTrendingEvents,
  fmtProb,
  fmtUsdCompact,
  impliedMultiple,
  searchPolymarketEvents,
  type PolyEvent,
} from "../polymarket";

const QUICK_TAGS = [
  { slug: "", label: "All" },
  { slug: "finance", label: "Finance" },
  { slug: "business", label: "Business" },
  { slug: "economics", label: "Economics" },
  { slug: "politics", label: "Politics" },
  { slug: "tech", label: "Tech" },
  { slug: "crypto", label: "Crypto" },
];

export default function Markets({ ticker, options }: FeaturePageProps) {
  const initialQuery = options["q"] ?? ticker ?? "";
  const activeTag = options["tag"] ?? "";
  const [query, setQuery] = useState(initialQuery);
  const [events, setEvents] = useState<PolyEvent[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);

  const setOptions = useSetOptions();
  const setSubpage = useSetSubpage();

  const linksPath = ticker ? `/api/poly/links?ticker=${encodeURIComponent(ticker)}` : "/api/poly/links";
  const linked = useApi<{ links: PolyLink[] }>(linksPath);

  const load = useCallback(async (q: string, tag: string) => {
    setLoading(true);
    setError(null);
    try {
      const list = q.trim() ? await searchPolymarketEvents(q.trim()) : await fetchTrendingEvents(30, tag || undefined);
      setEvents(list);
      setUpdatedAt(new Date().toISOString());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load Polymarket markets.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setQuery(options["q"] ?? ticker ?? "");
  }, [options, ticker]);

  useEffect(() => {
    void load(options["q"] ?? ticker ?? "", activeTag);
  }, [options, ticker, activeTag, load]);

  useWindowStatus({
    source: "Polymarket Gamma API",
    rows: events?.length ?? null,
    updatedAt,
    stale: false,
  });

  const openEvent = (slug: string) => {
    setOptions({ slug });
    setSubpage("EVENT");
  };

  const quickLink = async (ev: PolyEvent) => {
    const m = ev.markets[0];
    await api.post("/api/poly/links", {
      ticker: ticker ?? null,
      eventSlug: ev.slug,
      eventTitle: ev.title,
      marketId: m?.id ?? null,
      question: m?.question ?? ev.title,
      clobTokenId: m?.yesTokenId ?? null,
      role: "catalyst",
      direction: "watch",
    });
    linked.reload();
  };

  const columns: Column<PolyEvent>[] = [
    {
      key: "title",
      header: "Event / Top Market",
      render: (ev) => (
        <div>
          <button type="button" className="rs-link" onClick={() => openEvent(ev.slug)}>
            <strong>{ev.title}</strong>
          </button>
          {ev.markets.length > 1 && <span className="rs-note"> ({ev.markets.length} markets)</span>}
        </div>
      ),
    },
    {
      key: "yes",
      header: "Lead YES",
      numeric: true,
      render: (ev) => {
        const p = ev.markets[0]?.yesProb ?? null;
        return (
          <span className={p !== null && p >= 0.5 ? "rs-up" : "rs-muted"}>
            {fmtProb(p)}
          </span>
        );
      },
    },
    {
      key: "mult",
      header: "YES Payoff",
      numeric: true,
      render: (ev) => {
        const x = impliedMultiple(ev.markets[0]?.yesProb ?? null);
        return x ? `${x.toFixed(2)}x` : <span className="rs-muted">n/a</span>;
      },
    },
    {
      key: "vol24",
      header: "24h Vol",
      numeric: true,
      render: (ev) => fmtUsdCompact(ev.volume24h),
    },
    {
      key: "liq",
      header: "Liquidity",
      numeric: true,
      render: (ev) => fmtUsdCompact(ev.liquidity),
    },
    {
      key: "end",
      header: "Resolves",
      render: (ev) => ev.endDate ?? <span className="rs-muted">n/a</span>,
    },
    {
      key: "act",
      header: "",
      render: (ev) => (
        <div className="rs-actions">
          <Button onClick={() => openEvent(ev.slug)}>Inspect</Button>
          <Button onClick={() => void quickLink(ev)}>+ Link{ticker ? ` ${ticker}` : ""}</Button>
        </div>
      ),
    },
  ];

  const links = linked.data?.links ?? [];

  return (
    <div className="page">
      <div className="rs-head">
        <h2 className="rs-head__title">Polymarket{ticker ? ` — ${ticker}` : ""}</h2>
        <span className="rs-head__sub">Live prediction markets & implied catalyst odds</span>
      </div>

      <form
        className="rs-controls"
        onSubmit={(e) => {
          e.preventDefault();
          setOptions({ q: query.trim() || null, tag: null });
        }}
      >
        <TextField label="Search" value={query} onChange={setQuery} placeholder="e.g. Fed, NVDA, tariff, recession" />
        <Button type="submit" primary>Search</Button>
        {query && (
          <Button
            onClick={() => {
              setQuery("");
              setOptions({ q: null });
            }}
          >
            Clear
          </Button>
        )}
        <Button onClick={() => setSubpage("WATCH")}>Linked ({links.length})</Button>
      </form>

      <div className="rs-controls">
        <div className="rs-group" role="group" aria-label="Category">
          <span className="rs-group__label">Category</span>
          {QUICK_TAGS.map((t) => (
            <Button
              key={t.slug || "all"}
              className={activeTag === t.slug && !options["q"] ? "rs-on" : ""}
              onClick={() => {
                setQuery("");
                setOptions({ q: null, tag: t.slug || null });
              }}
            >
              {t.label}
            </Button>
          ))}
        </div>
      </div>

      {ticker && links.length > 0 && (
        <div className="rs-card">
          <h3 className="rs-card__title">Linked to {ticker} ({links.length})</h3>
          {links.map((l) => (
            <div key={l.linkId} className="rs-actions">
              <span className="rs-tag rs-tag--accent">{l.role.toUpperCase()}</span>
              <span className="rs-tag">{l.direction.toUpperCase()}</span>
              <button type="button" className="rs-link" onClick={() => openEvent(l.eventSlug)}>
                {l.question}
              </button>
              {l.note && <span className="rs-note">— {l.note}</span>}
            </div>
          ))}
        </div>
      )}

      {loading && !events ? (
        <LoadingRows rows={8} />
      ) : error && !events ? (
        <ErrorState message="Could not load Polymarket data." details={error} onRetry={() => void load(query, activeTag)} />
      ) : !events || events.length === 0 ? (
        <EmptyState>No matching Polymarket events found.</EmptyState>
      ) : (
        <DataTable label="Polymarket events" columns={columns} rows={events} rowKey={(e) => e.id || e.slug} />
      )}
    </div>
  );
}
